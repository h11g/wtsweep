import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanWorktrees } from "../src/cleaner.js";
import { discoverWorktrees } from "../src/discovery.js";
import { inspectWorktrees } from "../src/inspector.js";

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

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("cleanWorktrees", () => {
  test("protects dirty worktrees unless forced, deletes merged branches after prune, and supports trash mode", async () => {
    const sandbox = makeTempDir("wtsweep-clean-");
    const repo = path.join(sandbox, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(path.join(repo, "file.txt"), "hello\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "init");

    const wtSafe = path.join(sandbox, "wt-safe");
    git(repo, "worktree", "add", "-b", "feat/safe-clean", wtSafe);

    const wtDirty = path.join(sandbox, "wt-dirty");
    git(repo, "worktree", "add", "-b", "feat/dirty-hold", wtDirty);
    writeFileSync(path.join(wtDirty, "untracked.txt"), "keep me\n");

    const wtPrunable = path.join(sandbox, "wt-prunable");
    git(repo, "worktree", "add", "-b", "feat/prunable-branch", wtPrunable);
    rmSync(wtPrunable, { recursive: true, force: true });

    const discovered = await discoverWorktrees({
      roots: [sandbox],
      excludes: [],
      maxDepth: 6,
      concurrency: 2,
    });
    const records = await inspectWorktrees(discovered, { concurrency: 2 });

    // 1. Dry-run leaves everything intact
    const drySummary = await cleanWorktrees(records, {
      trash: false,
      deleteBranches: true,
      force: false,
      dryRun: true,
      concurrency: 1,
      pauseBetweenMs: 0,
    });
    expect(drySummary.skippedCount).toBe(1); // dirty skipped
    expect(existsSync(wtSafe)).toBe(true);
    expect(existsSync(wtDirty)).toBe(true);

    // 2. Real clean with trash + deleteBranches (without force)
    const fakeTrash = makeTempDir("wtsweep-faketrash-");

    const summary = await cleanWorktrees(records, {
      trash: true,
      trashDir: fakeTrash,
      deleteBranches: true,
      force: false,
      dryRun: false,
      concurrency: 1,
      pauseBetweenMs: 0,
    });

    expect(summary.failedCount).toBe(0);
    expect(summary.skippedCount).toBe(1); // dirty protected
    expect(summary.removedCount).toBe(2); // wtSafe trashed + wtPrunable pruned
    expect(existsSync(wtSafe)).toBe(false);
    expect(existsSync(wtDirty)).toBe(true);

    // Verify Trash received the directory
    const trashEntries = readdirSync(fakeTrash);
    expect(trashEntries.some((name) => name.startsWith("wt-safe-"))).toBe(true);

    // Verify merged branches were deleted AFTER git worktree prune!
    expect(summary.branchesDeleted).toContain("feat/safe-clean");
    expect(summary.branchesDeleted).toContain("feat/prunable-branch");
    const branches = git(repo, "branch", "--list");
    expect(branches).not.toContain("feat/safe-clean");
    expect(branches).not.toContain("feat/prunable-branch");

    // 3. Force clean the dirty worktree permanently
    const dirtyRecord = records.find((r) => r.path === wtDirty)!;
    const forceSummary = await cleanWorktrees([dirtyRecord], {
      trash: false,
      deleteBranches: false,
      force: true,
      dryRun: false,
      concurrency: 1,
      pauseBetweenMs: 0,
    });
    expect(forceSummary.removedCount).toBe(1);
    expect(existsSync(wtDirty)).toBe(false);
  });
});
