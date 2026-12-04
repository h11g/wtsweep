import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { getHomeDir } from "./config.js";
import { execCommand, yieldToEventLoop } from "./exec.js";
import type {
  CleanItemResult,
  CleanOptions,
  CleanSummary,
  WorktreeRecord,
} from "./types.js";

/**
 * Removes a directory tree in small paced chunks, yielding to the event loop
 * regularly so massive folders (like node_modules) do not spike CPU or block I/O.
 */
export async function gentleRemoveDir(
  targetDir: string,
  signal?: AbortSignal,
): Promise<void> {
  if (!existsSync(targetDir)) return;

  const stack: Array<{ dir: string; expanded: boolean }> = [{ dir: targetDir, expanded: false }];
  let opsCount = 0;

  while (stack.length > 0) {
    if (signal?.aborted) {
      throw new Error("Aborted");
    }

    const current = stack[stack.length - 1];
    if (current.expanded) {
      stack.pop();
      try {
        await rmdir(current.dir);
      } catch {
        // Fallback if directory still contains unexpected entries
        await rm(current.dir, { recursive: true, force: true });
      }
      opsCount++;
      if (opsCount % 80 === 0) {
        await yieldToEventLoop(2);
      }
      continue;
    }

    current.expanded = true;
    let entries;
    try {
      entries = await readdir(current.dir, { withFileTypes: true });
    } catch {
      stack.pop();
      continue;
    }

    for (const entry of entries) {
      if (signal?.aborted) throw new Error("Aborted");
      const entryPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: entryPath, expanded: false });
      } else {
        try {
          await unlink(entryPath);
        } catch {
          try {
            const st = await lstat(entryPath);
            if (st.isDirectory()) {
              stack.push({ dir: entryPath, expanded: false });
            }
          } catch {
            // already gone
          }
        }
        opsCount++;
        if (opsCount % 80 === 0) {
          await yieldToEventLoop(2);
        }
      }
    }
  }
}

function buildUniqueTrashName(baseName: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).slice(2, 7);
  return `${baseName}-${stamp}-${rand}`;
}

/**
 * Moves a worktree directory to the OS Trash (or an explicit `trashDir` override).
 * On the same filesystem, `rename()` is an O(1) metadata operation with near-zero CPU/I/O.
 */
async function moveToTrash(
  targetPath: string,
  trashDirOverride?: string,
  signal?: AbortSignal,
): Promise<{ destination: string; method: string }> {
  const baseName = path.basename(targetPath) || "worktree";
  const uniqueName = buildUniqueTrashName(baseName);

  if (trashDirOverride) {
    await mkdir(trashDirOverride, { recursive: true });
    const destination = path.join(trashDirOverride, uniqueName);
    try {
      await rename(targetPath, destination);
      return { destination, method: "rename->Trash" };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EXDEV") {
        const res = await execCommand("mv", [targetPath, destination], {
          signal,
          lowPriority: true,
          timeoutMs: 120_000,
        });
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || "Failed to move worktree to Trash");
        }
        return { destination, method: "mv->Trash" };
      }
      throw err;
    }
  }

  if (process.platform === "darwin") {
    const trashDir = path.join(getHomeDir(), ".Trash");
    const destination = path.join(trashDir, uniqueName);
    try {
      await mkdir(trashDir, { recursive: true });
      await rename(targetPath, destination);
      return { destination, method: "rename->Trash" };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        // Fallback to Finder via osascript when terminal lacks direct ~/.Trash TCC permission
        const escaped = targetPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const osa = await execCommand(
          "osascript",
          ["-e", `tell application "Finder" to delete POSIX file "${escaped}"`],
          { signal, lowPriority: true, timeoutMs: 30_000 },
        );
        if (osa.exitCode === 0) {
          return { destination: `~/.Trash/${baseName}`, method: "finder->Trash" };
        }
        throw new Error(osa.stderr.trim() || "Permission denied moving worktree to ~/.Trash");
      }
      if (code === "EXDEV") {
        const res = await execCommand("mv", [targetPath, destination], {
          signal,
          lowPriority: true,
          timeoutMs: 120_000,
        });
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || "Failed to move worktree to Trash");
        }
        return { destination, method: "mv->Trash" };
      }
      throw err;
    }
  }

  if (process.platform === "linux") {
    const xdgData =
      process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim().length > 0
        ? process.env.XDG_DATA_HOME
        : path.join(getHomeDir(), ".local", "share");
    const trashFilesDir = path.join(xdgData, "Trash", "files");
    const trashInfoDir = path.join(xdgData, "Trash", "info");
    await mkdir(trashFilesDir, { recursive: true });
    await mkdir(trashInfoDir, { recursive: true });

    const destination = path.join(trashFilesDir, uniqueName);
    const deletionDate = new Date().toISOString().slice(0, 19);
    const trashInfoContent = `[Trash Info]\nPath=${encodeURI(targetPath)}\nDeletionDate=${deletionDate}\n`;

    try {
      await rename(targetPath, destination);
      await writeFile(path.join(trashInfoDir, `${uniqueName}.trashinfo`), trashInfoContent, "utf8");
      return { destination, method: "rename->XDG-Trash" };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EXDEV") {
        const res = await execCommand("mv", [targetPath, destination], {
          signal,
          lowPriority: true,
          timeoutMs: 120_000,
        });
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || "Failed to move worktree to XDG Trash");
        }
        await writeFile(path.join(trashInfoDir, `${uniqueName}.trashinfo`), trashInfoContent, "utf8");
        return { destination, method: "mv->XDG-Trash" };
      }
      throw err;
    }
  }

  throw new Error(`--trash is not supported on platform ${process.platform}`);
}

async function tryDeleteMergedBranch(
  mainRepoPath: string | null,
  branch: string | null,
  merged: boolean | null,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!mainRepoPath || !branch || merged !== true) return null;
  // Never delete primary integration branches
  if (branch === "main" || branch === "master" || branch === "HEAD") return null;

  const res = await execCommand("git", ["-C", mainRepoPath, "branch", "-d", branch], {
    signal,
    lowPriority: true,
    timeoutMs: 10_000,
  });
  return res.exitCode === 0 ? branch : null;
}

/**
 * Cleans selected worktrees gently.
 * Defaults to sequential execution (`concurrency = 1`), low process priority (`nice -n 15`),
 * O(1) Trash moves when `--trash` is set, and batched `git worktree prune` per main repo.
 */
export async function cleanWorktrees(
  targets: readonly WorktreeRecord[],
  options: CleanOptions,
): Promise<CleanSummary> {
  const results: CleanItemResult[] = [];
  const reposToPrune = new Set<string>();
  const pendingBranchDeletes: Array<{
    mainRepoPath: string;
    branch: string;
    merged: boolean | null;
    resultIndex: number;
  }> = [];
  const branchesDeleted: string[] = [];

  for (let i = 0; i < targets.length; i++) {
    if (options.signal?.aborted) break;
    const record = targets[i];
    options.onProgress?.({ type: "start", index: i + 1, total: targets.length, record });

    const requiresForce = record.dirty || record.locked;
    if (requiresForce && !options.force) {
      const result: CleanItemResult = {
        record,
        status: "skipped",
        method: "protected",
        branchDeleted: null,
        freedBytes: 0,
        message: `Skipped (${record.safetyReasons.join("; ")}) — pass --force to delete`,
      };
      results.push(result);
      options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });
      continue;
    }

    if (options.dryRun) {
      const plannedMethod =
        record.kind === "prunable"
          ? "git worktree prune"
          : options.trash
            ? "move to trash + prune"
            : record.kind === "orphan"
              ? "gentle rm"
              : "git worktree remove";
      const result: CleanItemResult = {
        record,
        status: "dry-run",
        method: plannedMethod,
        branchDeleted:
          options.deleteBranches && record.merged === true && record.branch ? record.branch : null,
        freedBytes: record.sizeBytes ?? 0,
      };
      results.push(result);
      options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });
      continue;
    }

    const queueBranchDeleteIfEnabled = (resultIndex: number) => {
      if (options.deleteBranches && record.mainRepoPath && record.branch && record.merged === true) {
        pendingBranchDeletes.push({
          mainRepoPath: record.mainRepoPath,
          branch: record.branch,
          merged: record.merged,
          resultIndex,
        });
      }
    };

    let result: CleanItemResult;
    try {
      if (record.kind === "prunable") {
        if (record.locked && record.gitdir && existsSync(path.join(record.gitdir, "locked"))) {
          await unlink(path.join(record.gitdir, "locked"));
        }
        if (record.mainRepoPath && existsSync(record.mainRepoPath)) {
          reposToPrune.add(record.mainRepoPath);
        } else if (record.gitdir && existsSync(record.gitdir)) {
          await gentleRemoveDir(record.gitdir, options.signal);
        }
        queueBranchDeleteIfEnabled(results.length);

        result = {
          record,
          status: "pruned",
          method: "git worktree prune",
          branchDeleted: null,
          freedBytes: 0,
        };
      } else if (record.kind === "orphan") {
        if (options.trash) {
          const moved = await moveToTrash(record.path, options.trashDir, options.signal);
          result = {
            record,
            status: "trashed",
            method: moved.method,
            branchDeleted: null,
            freedBytes: record.sizeBytes ?? 0,
            message: moved.destination,
          };
        } else {
          await gentleRemoveDir(record.path, options.signal);
          result = {
            record,
            status: "removed",
            method: "gentle-rm",
            branchDeleted: null,
            freedBytes: record.sizeBytes ?? 0,
          };
        }
      } else if (options.trash) {
        if (record.locked && record.mainRepoPath) {
          await execCommand("git", ["-C", record.mainRepoPath, "worktree", "unlock", record.path], {
            signal: options.signal,
            lowPriority: true,
          });
        }
        const moved = await moveToTrash(record.path, options.trashDir, options.signal);
        if (record.mainRepoPath) {
          reposToPrune.add(record.mainRepoPath);
        }
        queueBranchDeleteIfEnabled(results.length);

        result = {
          record,
          status: "trashed",
          method: `${moved.method} + prune`,
          branchDeleted: null,
          freedBytes: record.sizeBytes ?? 0,
          message: moved.destination,
        };
      } else {
        // Standard permanent removal: unlock if needed, then git worktree remove or gentle-rm
        if (record.locked && record.mainRepoPath && options.force) {
          await execCommand("git", ["-C", record.mainRepoPath, "worktree", "unlock", record.path], {
            signal: options.signal,
            lowPriority: true,
          });
        }

        let removedViaGit = false;
        let lastErr = "";

        if (record.mainRepoPath && existsSync(record.mainRepoPath)) {
          const args = ["-C", record.mainRepoPath, "worktree", "remove"];
          if (options.force) args.push("--force");
          args.push(record.path);
          const gitRes = await execCommand("git", args, {
            signal: options.signal,
            lowPriority: true,
            timeoutMs: 120_000,
          });
          if (gitRes.exitCode === 0) {
            removedViaGit = true;
          } else {
            lastErr = gitRes.stderr.trim();
          }
        }

        if (!removedViaGit) {
          if (options.force || !existsSync(record.path)) {
            await gentleRemoveDir(record.path, options.signal);
            if (record.mainRepoPath) {
              reposToPrune.add(record.mainRepoPath);
            }
          } else {
            throw new Error(lastErr || "git worktree remove failed");
          }
        }

        queueBranchDeleteIfEnabled(results.length);

        result = {
          record,
          status: "removed",
          method: removedViaGit ? "git worktree remove" : "gentle-rm + prune",
          branchDeleted: null,
          freedBytes: record.sizeBytes ?? 0,
        };
      }
    } catch (err) {
      result = {
        record,
        status: "failed",
        method: "error",
        branchDeleted: null,
        freedBytes: 0,
        message: err instanceof Error ? err.message : String(err),
      };
    }

    results.push(result);
    options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });

    if (options.pauseBetweenMs > 0 && i < targets.length - 1) {
      await yieldToEventLoop(options.pauseBetweenMs);
    }
  }

  // Batch `git worktree prune` once per main repository to avoid redundant git spawns
  if (!options.dryRun && !options.signal?.aborted) {
    for (const repoPath of reposToPrune) {
      await execCommand("git", ["-C", repoPath, "worktree", "prune"], {
        signal: options.signal,
        lowPriority: true,
        timeoutMs: 15_000,
      });
    }

    // Delete merged branches after worktree metadata has been pruned
    for (const pending of pendingBranchDeletes) {
      if (options.signal?.aborted) break;
      const deletedBranch = await tryDeleteMergedBranch(
        pending.mainRepoPath,
        pending.branch,
        pending.merged,
        options.signal,
      );
      if (deletedBranch) {
        branchesDeleted.push(deletedBranch);
        if (results[pending.resultIndex]) {
          results[pending.resultIndex].branchDeleted = deletedBranch;
        }
      }
    }
  }

  let removedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let freedBytes = 0;

  for (const r of results) {
    if (r.status === "removed" || r.status === "trashed" || r.status === "pruned") {
      removedCount++;
      freedBytes += r.freedBytes;
    } else if (r.status === "skipped") {
      skippedCount++;
    } else if (r.status === "failed") {
      failedCount++;
    } else if (r.status === "dry-run") {
      removedCount++;
      freedBytes += r.freedBytes;
    }
  }

  return {
    results,
    removedCount,
    skippedCount,
    failedCount,
    freedBytes,
    branchesDeleted,
  };
}
