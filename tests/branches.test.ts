import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  cleanBranches,
  filterBranches,
  inspectBranches,
  sortBranches,
} from "../src/branches.js";
import { discoverRepositories } from "../src/discovery.js";
import type { BranchRecord } from "../src/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initRepo(repoDir: string, defaultBranch = "main"): void {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, "init", "-b", defaultBranch);
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "config", "user.name", "Test User");
  writeFileSync(path.join(repoDir, "README.md"), "# test\n");
  git(repoDir, "add", ".");
  git(repoDir, "commit", "-m", "initial commit");
}

function commitFile(repoDir: string, filename: string, content: string, message: string): void {
  writeFileSync(path.join(repoDir, filename), content);
  git(repoDir, "add", filename);
  git(repoDir, "commit", "-m", message);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("branch discovery, inspection, filtering, and cleaning", () => {
  test("discovers repos including bare repos and respects excludes", async () => {
    const sandbox = makeTempDir("wtsweep-br-disc-");
    const repo = path.join(sandbox, "app-repo");
    initRepo(repo);

    const excludedRepo = path.join(sandbox, "ignored-dir", "skip-repo");
    initRepo(excludedRepo);

    const bareRepo = path.join(sandbox, "bare-repo.git");
    git(sandbox, "clone", "--bare", repo, bareRepo);

    const repos = await discoverRepositories({
      roots: [sandbox],
      excludes: ["ignored-dir"],
      maxDepth: 6,
      concurrency: 2,
    });

    const paths = repos.map((r) => r.path);
    expect(paths).toContain(repo);
    expect(paths).toContain(bareRepo);
    expect(paths).not.toContain(excludedRepo);
    expect(repos.find((r) => r.path === bareRepo)?.bare).toBe(true);
  });

  test("classifies merged, gone, synced-unmerged, local-unmerged, and checked-out branches", async () => {
    const sandbox = makeTempDir("wtsweep-br-insp-");
    const remote = path.join(sandbox, "remote.git");
    mkdirSync(remote, { recursive: true });
    git(remote, "init", "--bare", "-b", "main");

    const repo = path.join(sandbox, "repo");
    initRepo(repo, "main");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    git(repo, "remote", "set-head", "origin", "main");

    // 1. Merged branch -> safe
    git(repo, "checkout", "-b", "feat/merged");
    commitFile(repo, "merged.txt", "done\n", "feat: merged work");
    git(repo, "checkout", "main");
    git(repo, "merge", "--no-ff", "feat/merged", "-m", "merge feat/merged");
    git(repo, "push", "origin", "main");

    // 2. Gone upstream (squash-merged / remote branch deleted) -> caution
    git(repo, "checkout", "-b", "feat/gone-squash");
    commitFile(repo, "gone.txt", "squashed\n", "feat: squash me");
    git(repo, "push", "-u", "origin", "feat/gone-squash");
    git(repo, "checkout", "main");
    git(repo, "push", "origin", "--delete", "feat/gone-squash");
    git(repo, "fetch", "--prune");

    // 3. Unmerged but synced with upstream -> caution
    git(repo, "checkout", "-b", "feat/synced");
    commitFile(repo, "synced.txt", "wip\n", "feat: pushed wip");
    git(repo, "push", "-u", "origin", "feat/synced");
    git(repo, "checkout", "main");

    // 4. Unmerged with unpushed commits (no upstream) -> danger
    git(repo, "checkout", "-b", "feat/local-unpushed");
    commitFile(repo, "local.txt", "local\n", "feat: local only");
    git(repo, "checkout", "main");

    // 5. Checked out in a linked worktree (and merged) -> danger (checked-out)
    const wtDir = path.join(sandbox, "wt-branch");
    git(repo, "worktree", "add", "-b", "feat/in-worktree", wtDir);

    // 6. Currently checked out non-default branch in main repo -> danger (checked-out)
    git(repo, "checkout", "-b", "feat/current-main");

    const repos = await discoverRepositories({
      roots: [sandbox],
      excludes: ["remote.git"],
      maxDepth: 6,
      concurrency: 2,
    });
    expect(repos.length).toBe(1);

    const records = await inspectBranches(repos, { concurrency: 2 });
    const byName = new Map(records.map((r) => [r.name, r]));

    // Default branch 'main' is excluded from cleanup list
    expect(byName.has("main")).toBe(false);

    const mergedRec = byName.get("feat/merged")!;
    expect(mergedRec.kind).toBe("merged");
    expect(mergedRec.safety).toBe("safe");
    expect(mergedRec.merged).toBe(true);

    const goneRec = byName.get("feat/gone-squash")!;
    expect(goneRec.kind).toBe("gone");
    expect(goneRec.safety).toBe("caution");
    expect(goneRec.upstreamGone).toBe(true);
    expect(goneRec.merged).toBe(false);

    const syncedRec = byName.get("feat/synced")!;
    expect(syncedRec.kind).toBe("unmerged");
    expect(syncedRec.safety).toBe("caution");
    expect(syncedRec.upstream).toBe("origin/feat/synced");
    expect(syncedRec.upstreamAhead).toBe(0);

    const localRec = byName.get("feat/local-unpushed")!;
    expect(localRec.kind).toBe("unmerged");
    expect(localRec.safety).toBe("danger");
    expect(localRec.aheadCount).toBe(1);

    const wtRec = byName.get("feat/in-worktree")!;
    expect(wtRec.kind).toBe("checked-out");
    expect(wtRec.safety).toBe("danger");
    expect(wtRec.checkedOutPath).toBe(wtDir);

    const curRec = byName.get("feat/current-main")!;
    expect(curRec.kind).toBe("checked-out");
    expect(curRec.safety).toBe("danger");
    expect(curRec.isCurrent).toBe(true);
    expect(curRec.checkedOutPath).toBe(repo);
  });

  test("filterBranches and sortBranches cover filter modes, query, age, and sort orders", () => {
    const now = 1_700_100_000_000;
    const mk = (overrides: Partial<BranchRecord>): BranchRecord => ({
      id: "branch:/repo::b",
      kind: "merged",
      name: "b",
      repoPath: "/repo",
      repoName: "repo",
      headSha: "1234567",
      isCurrent: false,
      checkedOutPath: null,
      isProtectedName: false,
      upstream: null,
      upstreamGone: false,
      upstreamAhead: null,
      upstreamBehind: null,
      merged: true,
      mergedInto: "main",
      aheadCount: 0,
      behindCount: 0,
      lastCommitSubject: "subject",
      lastCommitTimeMs: now - 10 * 86_400_000,
      lastActiveMs: now - 10 * 86_400_000,
      safety: "safe",
      safetyReasons: ["merged into main"],
      sourceHint: null,
      ...overrides,
    });

    const records: BranchRecord[] = [
      mk({
        id: "1",
        name: "feat/zeta",
        repoName: "beta",
        safety: "danger",
        kind: "unmerged",
        merged: false,
        lastActiveMs: now - 2 * 86_400_000,
      }),
      mk({
        id: "2",
        name: "feat/alpha",
        repoName: "alpha",
        safety: "safe",
        kind: "merged",
        merged: true,
        lastActiveMs: now - 20 * 86_400_000,
      }),
      mk({
        id: "3",
        name: "feat/gone",
        repoName: "alpha",
        safety: "caution",
        kind: "gone",
        merged: false,
        upstreamGone: true,
        upstream: "origin/feat/gone",
        lastActiveMs: now - 5 * 86_400_000,
      }),
      mk({
        id: "4",
        name: "feat/active",
        repoName: "beta",
        safety: "danger",
        kind: "checked-out",
        checkedOutPath: "/repo-wt",
        lastActiveMs: now - 1 * 86_400_000,
      }),
    ];

    expect(filterBranches(records, { mode: "safe" }).map((r) => r.id)).toEqual(["2"]);
    expect(filterBranches(records, { mode: "gone" }).map((r) => r.id)).toEqual(["3"]);
    expect(filterBranches(records, { mode: "checked-out" }).map((r) => r.id)).toEqual(["4"]);
    expect(
      filterBranches(records, { olderThanMs: 7 * 86_400_000, nowMs: now }).map((r) => r.id),
    ).toEqual(["2"]);
    expect(filterBranches(records, { query: "zeta" }).map((r) => r.id)).toEqual(["1"]);

    expect(sortBranches(records, "safety").map((r) => r.id)).toEqual(["2", "3", "1", "4"]);
    expect(sortBranches(records, "age").map((r) => r.id)).toEqual(["2", "3", "1", "4"]);
    expect(sortBranches(records, "name").map((r) => r.name)).toEqual([
      "feat/active",
      "feat/alpha",
      "feat/gone",
      "feat/zeta",
    ]);
    expect(sortBranches(records, "repo").map((r) => `${r.repoName}:${r.name}`)).toEqual([
      "alpha:feat/alpha",
      "alpha:feat/gone",
      "beta:feat/active",
      "beta:feat/zeta",
    ]);
  });

  test("cleanBranches handles dry-run, protects danger unless forced, deletes merged even off-main, and skips checked-out", async () => {
    const sandbox = makeTempDir("wtsweep-br-clean-");
    const remote = path.join(sandbox, "remote.git");
    mkdirSync(remote, { recursive: true });
    git(remote, "init", "--bare", "-b", "main");

    const repo = path.join(sandbox, "repo");
    initRepo(repo, "main");
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-u", "origin", "main");
    git(repo, "remote", "set-head", "origin", "main");

    // Merged branch (safe)
    git(repo, "checkout", "-b", "feat/merged-clean");
    git(repo, "checkout", "main");

    // Gone branch (caution)
    git(repo, "checkout", "-b", "feat/gone-clean");
    commitFile(repo, "gone.txt", "1\n", "squash candidate");
    git(repo, "push", "-u", "origin", "feat/gone-clean");
    git(repo, "checkout", "main");
    git(repo, "push", "origin", "--delete", "feat/gone-clean");
    git(repo, "fetch", "--prune");

    // Unmerged local branch (danger)
    git(repo, "checkout", "-b", "feat/unmerged-hold");
    commitFile(repo, "hold.txt", "keep\n", "unmerged commit");

    // Checked-out branch in main repo (note: HEAD is currently on feat/current-hold,
    // which also tests deleting feat/merged-clean while HEAD is NOT on main!)
    git(repo, "checkout", "-b", "feat/current-hold", "main");

    const repos = await discoverRepositories({
      roots: [sandbox],
      excludes: ["remote.git"],
      maxDepth: 6,
      concurrency: 2,
    });
    const records = await inspectBranches(repos, { concurrency: 2 });

    // 1. Dry-run
    const drySummary = await cleanBranches(records, {
      force: false,
      dryRun: true,
      pauseBetweenMs: 0,
    });
    expect(drySummary.deletedCount).toBe(2); // merged + gone
    expect(drySummary.skippedCount).toBe(2); // unmerged danger + checked-out
    expect(git(repo, "branch", "--list")).toContain("feat/merged-clean");

    // 2. Real clean without force -> deletes safe & caution, skips danger & checked-out
    const summary = await cleanBranches(records, {
      force: false,
      dryRun: false,
      pauseBetweenMs: 0,
    });
    expect(summary.failedCount).toBe(0);
    expect(summary.deletedCount).toBe(2);
    expect(summary.skippedCount).toBe(2);

    const remainingAfterNonForce = git(repo, "branch", "--list");
    expect(remainingAfterNonForce).not.toContain("feat/merged-clean");
    expect(remainingAfterNonForce).not.toContain("feat/gone-clean");
    expect(remainingAfterNonForce).toContain("feat/unmerged-hold");
    expect(remainingAfterNonForce).toContain("feat/current-hold");

    // 3. Force clean -> deletes unmerged danger branch, STILL skips checked-out branch
    const remainingRecords = records.filter(
      (r) => r.name === "feat/unmerged-hold" || r.name === "feat/current-hold",
    );
    const forceSummary = await cleanBranches(remainingRecords, {
      force: true,
      dryRun: false,
      pauseBetweenMs: 0,
    });
    expect(forceSummary.failedCount).toBe(0);
    expect(forceSummary.deletedCount).toBe(1);
    expect(forceSummary.skippedCount).toBe(1);

    const finalBranches = git(repo, "branch", "--list");
    expect(finalBranches).not.toContain("feat/unmerged-hold");
    expect(finalBranches).toContain("feat/current-hold");
    expect(existsSync(repo)).toBe(true);
  });
});
