import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { discoverWorktrees } from "../src/discovery.js";
import { computeSizesInBackground, inspectWorktrees } from "../src/inspector.js";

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

describe("inspectWorktrees", () => {
  test("classifies clean+merged as safe, unmerged as caution, dirty as danger, and computes disk size", async () => {
    const sandbox = makeTempDir("wtsweep-insp-");
    const repo = path.join(sandbox, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(path.join(repo, "base.txt"), "hello\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "base");

    // 1. Clean + merged worktree
    const mergedWt = path.join(sandbox, ".codex", "worktrees", "merged-wt");
    mkdirSync(path.dirname(mergedWt), { recursive: true });
    git(repo, "worktree", "add", "-b", "feat/merged", mergedWt);

    // 2. Unmerged ahead worktree
    const aheadWt = path.join(sandbox, "ahead-wt");
    git(repo, "worktree", "add", "-b", "feat/ahead", aheadWt);
    git(aheadWt, "config", "user.email", "test@example.com");
    git(aheadWt, "config", "user.name", "Test User");
    writeFileSync(path.join(aheadWt, "new.txt"), "unmerged commit\n");
    git(aheadWt, "add", ".");
    git(aheadWt, "commit", "-m", "ahead commit");

    // 3. Dirty worktree (modified + untracked)
    const dirtyWt = path.join(sandbox, "dirty-wt");
    git(repo, "worktree", "add", "-b", "feat/dirty", dirtyWt);
    writeFileSync(path.join(dirtyWt, "base.txt"), "modified\n");
    writeFileSync(path.join(dirtyWt, "scratch.tmp"), "untracked\n");

    const discovered = await discoverWorktrees({
      roots: [sandbox],
      excludes: [],
      maxDepth: 8,
      concurrency: 2,
    });

    const records = await inspectWorktrees(discovered, { concurrency: 2 });
    await computeSizesInBackground(records, { concurrency: 2 });

    const byPath = new Map(records.map((r) => [r.path, r]));

    const recMerged = byPath.get(mergedWt)!;
    expect(recMerged.safety).toBe("safe");
    expect(recMerged.merged).toBe(true);
    expect(recMerged.dirty).toBe(false);
    expect(recMerged.sourceHint).toBe("codex");
    expect(recMerged.sizeState).toBe("done");
    expect(recMerged.sizeBytes).toBeGreaterThan(0);

    const recAhead = byPath.get(aheadWt)!;
    expect(recAhead.safety).toBe("caution");
    expect(recAhead.merged).toBe(false);
    expect(recAhead.aheadCount).toBe(1);

    const recDirty = byPath.get(dirtyWt)!;
    expect(recDirty.safety).toBe("danger");
    expect(recDirty.dirty).toBe(true);
    expect(recDirty.modifiedCount).toBe(1);
    expect(recDirty.untrackedCount).toBe(1);
  });
});
