import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverWorktrees } from "../src/discovery.js";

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

function initRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, "init", "-b", "main");
  git(repoDir, "config", "user.email", "test@example.com");
  git(repoDir, "config", "user.name", "Test User");
  writeFileSync(path.join(repoDir, "README.md"), "# test\n");
  git(repoDir, "add", ".");
  git(repoDir, "commit", "-m", "initial commit");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("discoverWorktrees", () => {
  test("discovers linked, hidden-dir, external reverse-lookup, prunable, locked, and orphan worktrees while ignoring submodules", async () => {
    const sandbox = makeTempDir("wtsweep-disc-");
    const scanRoot = path.join(sandbox, "scan-root");
    const externalRoot = path.join(sandbox, "external-root");
    mkdirSync(scanRoot, { recursive: true });
    mkdirSync(externalRoot, { recursive: true });

    // 1. Main repo inside scanRoot
    const mainRepo = path.join(scanRoot, "my-app");
    initRepo(mainRepo);

    // 1a. Linked worktree inside hidden agent directory (.claude/worktrees/wt-hidden)
    const hiddenWt = path.join(mainRepo, ".claude", "worktrees", "wt-hidden");
    mkdirSync(path.dirname(hiddenWt), { recursive: true });
    git(mainRepo, "worktree", "add", "-b", "feat/hidden", hiddenWt);

    // 1b. Linked worktree outside scanRoot (must be found via reverse lookup!)
    const externalWt = path.join(externalRoot, "wt-outside");
    git(mainRepo, "worktree", "add", "-b", "feat/outside", externalWt);

    // 1c. Locked worktree
    const lockedWt = path.join(scanRoot, "wt-locked");
    git(mainRepo, "worktree", "add", "-b", "feat/locked", lockedWt);
    git(mainRepo, "worktree", "lock", "--reason", "WIP hold", lockedWt);

    // 1d. Prunable worktree (create then manually delete directory)
    const prunableWt = path.join(scanRoot, "wt-gone");
    git(mainRepo, "worktree", "add", "-b", "feat/gone", prunableWt);
    rmSync(prunableWt, { recursive: true, force: true });

    // 2. Orphan worktree (main repo deleted after worktree created)
    const doomedRepo = path.join(sandbox, "doomed-repo");
    initRepo(doomedRepo);
    const orphanWt = path.join(scanRoot, "wt-orphan");
    git(doomedRepo, "worktree", "add", "-b", "feat/orphan", orphanWt);
    rmSync(doomedRepo, { recursive: true, force: true });

    // 3. Submodule-style .git file inside mainRepo (must NOT be treated as a worktree)
    const fakeSubmod = path.join(mainRepo, "vendor-submod");
    mkdirSync(fakeSubmod, { recursive: true });
    writeFileSync(path.join(fakeSubmod, ".git"), "gitdir: ../.git/modules/vendor-submod\n");

    const found = await discoverWorktrees({
      roots: [scanRoot],
      excludes: [],
      maxDepth: 10,
      concurrency: 2,
    });

    const byPath = new Map(found.map((r) => [r.path, r]));

    expect(byPath.get(hiddenWt)?.kind).toBe("linked");
    expect(byPath.get(externalWt)?.kind).toBe("linked");
    expect(byPath.get(lockedWt)?.kind).toBe("linked");
    expect(byPath.get(lockedWt)?.locked).toBe(true);
    expect(byPath.get(lockedWt)?.lockReason).toBe("WIP hold");

    expect(byPath.get(prunableWt)?.kind).toBe("prunable");
    expect(byPath.get(orphanWt)?.kind).toBe("orphan");
    expect(byPath.has(fakeSubmod)).toBe(false);
    expect(found.length).toBe(5);
  });
});
