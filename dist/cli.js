import { createRequire } from "node:module";
var __require = /* @__PURE__ */ createRequire(import.meta.url);

// src/cli.ts
import path6 from "node:path";

// src/cleaner.ts
import { existsSync as existsSync2 } from "node:fs";
import { lstat, mkdir, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path2 from "node:path";

// src/config.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
var DEFAULT_EXCLUDE_DIR_NAMES = new Set([
  "Library",
  "Applications",
  "Movies",
  "Music",
  "Pictures",
  "Public",
  ".Trash",
  "Trash",
  "$RECYCLE.BIN",
  "System Volume Information",
  ".Spotlight-V100",
  ".fseventsd",
  ".DocumentRevisions-V100",
  ".TemporaryItems",
  "Photos Library.photoslibrary",
  "node_modules",
  ".pnpm-store",
  ".npm",
  ".nvm",
  ".bun",
  ".yarn",
  ".cache",
  "Cache",
  "Caches",
  "CachedData",
  ".venv",
  "venv",
  "__pycache__",
  ".tox",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".cargo",
  ".rustup",
  "target",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".gradle",
  ".m2",
  "Pods",
  "DerivedData",
  ".terraform",
  ".vagrant",
  "vendor",
  ".vscode",
  ".vscode-server",
  ".docker",
  ".orbstack",
  ".lima",
  "go"
]);
var DEFAULT_CONFIG = {
  roots: [],
  excludes: [],
  defaultTrash: false,
  defaultDeleteBranches: false,
  theme: "auto",
  scanConcurrency: 4,
  sizeConcurrency: 2,
  deleteConcurrency: 1,
  maxDepth: 12
};
function getHomeDir() {
  const envHome = process.env.HOME || process.env.USERPROFILE;
  return envHome && envHome.trim().length > 0 ? envHome : os.homedir();
}
function getConfigPath() {
  const xdgConfig = process.env.XDG_CONFIG_HOME;
  const base = xdgConfig && xdgConfig.trim().length > 0 ? xdgConfig : path.join(getHomeDir(), ".config");
  return path.join(base, "wtsweep", "config.json");
}
function getDefaultScanRoots() {
  const candidates = [getHomeDir(), os.tmpdir()];
  const unique = [];
  const seen = new Set;
  for (const dir of candidates) {
    if (!dir)
      continue;
    const resolved = path.resolve(dir);
    if (!seen.has(resolved) && existsSync(resolved)) {
      seen.add(resolved);
      unique.push(resolved);
    }
  }
  return unique;
}
function loadConfig(configPath = getConfigPath()) {
  try {
    if (!existsSync(configPath)) {
      return { ...DEFAULT_CONFIG };
    }
    const raw = readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      roots: Array.isArray(parsed.roots) ? parsed.roots.filter((item) => typeof item === "string" && item.trim().length > 0) : [],
      excludes: Array.isArray(parsed.excludes) ? parsed.excludes.filter((item) => typeof item === "string" && item.trim().length > 0) : [],
      defaultTrash: typeof parsed.defaultTrash === "boolean" ? parsed.defaultTrash : DEFAULT_CONFIG.defaultTrash,
      defaultDeleteBranches: typeof parsed.defaultDeleteBranches === "boolean" ? parsed.defaultDeleteBranches : DEFAULT_CONFIG.defaultDeleteBranches,
      theme: parsed.theme === "dark" || parsed.theme === "light" || parsed.theme === "auto" ? parsed.theme : DEFAULT_CONFIG.theme,
      scanConcurrency: clampInt(parsed.scanConcurrency, 1, 16, DEFAULT_CONFIG.scanConcurrency),
      sizeConcurrency: clampInt(parsed.sizeConcurrency, 1, 8, DEFAULT_CONFIG.sizeConcurrency),
      deleteConcurrency: clampInt(parsed.deleteConcurrency, 1, 4, DEFAULT_CONFIG.deleteConcurrency),
      maxDepth: clampInt(parsed.maxDepth, 2, 32, DEFAULT_CONFIG.maxDepth)
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}
function saveConfig(config, configPath = getConfigPath()) {
  const dir = path.dirname(configPath);
  mkdirSync(dir, { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}
`, "utf8");
}
function resolveEffectiveRoots(cliRoots, config) {
  const raw = cliRoots.length > 0 ? cliRoots : config.roots.length > 0 ? [...getDefaultScanRoots(), ...config.roots] : getDefaultScanRoots();
  const seen = new Set;
  const resolvedList = [];
  for (const r of raw) {
    const expanded = expandHome(r);
    const abs = path.resolve(expanded);
    if (!seen.has(abs)) {
      seen.add(abs);
      resolvedList.push(abs);
    }
  }
  return resolvedList;
}
function expandHome(inputPath) {
  if (inputPath === "~")
    return getHomeDir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(getHomeDir(), inputPath.slice(2));
  }
  return inputPath;
}
function clampInt(value, min, max, fallback) {
  if (typeof value !== "number" || !Number.isFinite(value))
    return fallback;
  const rounded = Math.trunc(value);
  return Math.min(max, Math.max(min, rounded));
}

// src/exec.ts
import { spawn } from "node:child_process";
var IS_POSIX = process.platform !== "win32";
function execCommand(command, args, options = {}) {
  const {
    cwd,
    timeoutMs = 15000,
    signal,
    lowPriority = true,
    env
  } = options;
  if (signal?.aborted) {
    return Promise.resolve({
      exitCode: -1,
      stdout: "",
      stderr: "Aborted",
      timedOut: false,
      aborted: true
    });
  }
  return new Promise((resolve) => {
    const finalCmd = lowPriority && IS_POSIX ? "nice" : command;
    const finalArgs = lowPriority && IS_POSIX ? ["-n", "15", command, ...args] : args;
    const child = spawn(finalCmd, finalArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        ...env
      },
      windowsHide: true
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;
    let timedOut = false;
    let aborted = false;
    const cleanup = () => {
      if (timer)
        clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };
    const finish = (exitCode) => {
      if (settled)
        return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted
      });
    };
    const killChild = () => {
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          try {
            if (!child.killed)
              child.kill("SIGKILL");
          } catch {}
        }, 500).unref();
      } catch {}
    };
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs) : undefined;
    timer?.unref();
    const onAbort = () => {
      aborted = true;
      killChild();
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdout?.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      stderrChunks.push(Buffer.from(err.message));
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}
async function mapWithConcurrency(items, concurrency, worker, signal) {
  const limit = Math.max(1, Math.trunc(concurrency));
  const results = new Array(items.length);
  let nextIndex = 0;
  async function runWorker() {
    while (nextIndex < items.length) {
      if (signal?.aborted)
        return;
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}
function yieldToEventLoop(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// src/cleaner.ts
async function gentleRemoveDir(targetDir, signal) {
  if (!existsSync2(targetDir))
    return;
  const stack = [{ dir: targetDir, expanded: false }];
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
      if (signal?.aborted)
        throw new Error("Aborted");
      const entryPath = path2.join(current.dir, entry.name);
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
          } catch {}
        }
        opsCount++;
        if (opsCount % 80 === 0) {
          await yieldToEventLoop(2);
        }
      }
    }
  }
}
function buildUniqueTrashName(baseName) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).slice(2, 7);
  return `${baseName}-${stamp}-${rand}`;
}
async function moveToTrash(targetPath, trashDirOverride, signal) {
  const baseName = path2.basename(targetPath) || "worktree";
  const uniqueName = buildUniqueTrashName(baseName);
  if (trashDirOverride) {
    await mkdir(trashDirOverride, { recursive: true });
    const destination = path2.join(trashDirOverride, uniqueName);
    try {
      await rename(targetPath, destination);
      return { destination, method: "rename->Trash" };
    } catch (err) {
      const code = err.code;
      if (code === "EXDEV") {
        const res = await execCommand("mv", [targetPath, destination], {
          signal,
          lowPriority: true,
          timeoutMs: 120000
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
    const trashDir = path2.join(getHomeDir(), ".Trash");
    const destination = path2.join(trashDir, uniqueName);
    try {
      await mkdir(trashDir, { recursive: true });
      await rename(targetPath, destination);
      return { destination, method: "rename->Trash" };
    } catch (err) {
      const code = err.code;
      if (code === "EPERM" || code === "EACCES") {
        const escaped = targetPath.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
        const osa = await execCommand("osascript", ["-e", `tell application "Finder" to delete POSIX file "${escaped}"`], { signal, lowPriority: true, timeoutMs: 30000 });
        if (osa.exitCode === 0) {
          return { destination: `~/.Trash/${baseName}`, method: "finder->Trash" };
        }
        throw new Error(osa.stderr.trim() || "Permission denied moving worktree to ~/.Trash");
      }
      if (code === "EXDEV") {
        const res = await execCommand("mv", [targetPath, destination], {
          signal,
          lowPriority: true,
          timeoutMs: 120000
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
    const xdgData = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim().length > 0 ? process.env.XDG_DATA_HOME : path2.join(getHomeDir(), ".local", "share");
    const trashFilesDir = path2.join(xdgData, "Trash", "files");
    const trashInfoDir = path2.join(xdgData, "Trash", "info");
    await mkdir(trashFilesDir, { recursive: true });
    await mkdir(trashInfoDir, { recursive: true });
    const destination = path2.join(trashFilesDir, uniqueName);
    const deletionDate = new Date().toISOString().slice(0, 19);
    const trashInfoContent = `[Trash Info]
Path=${encodeURI(targetPath)}
DeletionDate=${deletionDate}
`;
    try {
      await rename(targetPath, destination);
      await writeFile(path2.join(trashInfoDir, `${uniqueName}.trashinfo`), trashInfoContent, "utf8");
      return { destination, method: "rename->XDG-Trash" };
    } catch (err) {
      const code = err.code;
      if (code === "EXDEV") {
        const res = await execCommand("mv", [targetPath, destination], {
          signal,
          lowPriority: true,
          timeoutMs: 120000
        });
        if (res.exitCode !== 0) {
          throw new Error(res.stderr.trim() || "Failed to move worktree to XDG Trash");
        }
        await writeFile(path2.join(trashInfoDir, `${uniqueName}.trashinfo`), trashInfoContent, "utf8");
        return { destination, method: "mv->XDG-Trash" };
      }
      throw err;
    }
  }
  throw new Error(`--trash is not supported on platform ${process.platform}`);
}
async function tryDeleteMergedBranch(mainRepoPath, branch, merged, signal) {
  if (!mainRepoPath || !branch || merged !== true)
    return null;
  if (branch === "main" || branch === "master" || branch === "HEAD")
    return null;
  const res = await execCommand("git", ["-C", mainRepoPath, "branch", "-d", branch], {
    signal,
    lowPriority: true,
    timeoutMs: 1e4
  });
  return res.exitCode === 0 ? branch : null;
}
async function cleanWorktrees(targets, options) {
  const results = [];
  const reposToPrune = new Set;
  const pendingBranchDeletes = [];
  const branchesDeleted = [];
  for (let i = 0;i < targets.length; i++) {
    if (options.signal?.aborted)
      break;
    const record = targets[i];
    options.onProgress?.({ type: "start", index: i + 1, total: targets.length, record });
    const requiresForce = record.dirty || record.locked;
    if (requiresForce && !options.force) {
      const result = {
        record,
        status: "skipped",
        method: "protected",
        branchDeleted: null,
        freedBytes: 0,
        message: `Skipped (${record.safetyReasons.join("; ")}) — pass --force to delete`
      };
      results.push(result);
      options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });
      continue;
    }
    if (options.dryRun) {
      const plannedMethod = record.kind === "prunable" ? "git worktree prune" : options.trash ? "move to trash + prune" : record.kind === "orphan" ? "gentle rm" : "git worktree remove";
      const result = {
        record,
        status: "dry-run",
        method: plannedMethod,
        branchDeleted: options.deleteBranches && record.merged === true && record.branch ? record.branch : null,
        freedBytes: record.sizeBytes ?? 0
      };
      results.push(result);
      options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });
      continue;
    }
    const queueBranchDeleteIfEnabled = (resultIndex) => {
      if (options.deleteBranches && record.mainRepoPath && record.branch && record.merged === true) {
        pendingBranchDeletes.push({
          mainRepoPath: record.mainRepoPath,
          branch: record.branch,
          merged: record.merged,
          resultIndex
        });
      }
    };
    let result;
    try {
      if (record.kind === "prunable") {
        if (record.locked && record.gitdir && existsSync2(path2.join(record.gitdir, "locked"))) {
          await unlink(path2.join(record.gitdir, "locked"));
        }
        if (record.mainRepoPath && existsSync2(record.mainRepoPath)) {
          reposToPrune.add(record.mainRepoPath);
        } else if (record.gitdir && existsSync2(record.gitdir)) {
          await gentleRemoveDir(record.gitdir, options.signal);
        }
        queueBranchDeleteIfEnabled(results.length);
        result = {
          record,
          status: "pruned",
          method: "git worktree prune",
          branchDeleted: null,
          freedBytes: 0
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
            message: moved.destination
          };
        } else {
          await gentleRemoveDir(record.path, options.signal);
          result = {
            record,
            status: "removed",
            method: "gentle-rm",
            branchDeleted: null,
            freedBytes: record.sizeBytes ?? 0
          };
        }
      } else if (options.trash) {
        if (record.locked && record.mainRepoPath) {
          await execCommand("git", ["-C", record.mainRepoPath, "worktree", "unlock", record.path], {
            signal: options.signal,
            lowPriority: true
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
          message: moved.destination
        };
      } else {
        if (record.locked && record.mainRepoPath && options.force) {
          await execCommand("git", ["-C", record.mainRepoPath, "worktree", "unlock", record.path], {
            signal: options.signal,
            lowPriority: true
          });
        }
        let removedViaGit = false;
        let lastErr = "";
        if (record.mainRepoPath && existsSync2(record.mainRepoPath)) {
          const args = ["-C", record.mainRepoPath, "worktree", "remove"];
          if (options.force)
            args.push("--force");
          args.push(record.path);
          const gitRes = await execCommand("git", args, {
            signal: options.signal,
            lowPriority: true,
            timeoutMs: 120000
          });
          if (gitRes.exitCode === 0) {
            removedViaGit = true;
          } else {
            lastErr = gitRes.stderr.trim();
          }
        }
        if (!removedViaGit) {
          if (options.force || !existsSync2(record.path)) {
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
          freedBytes: record.sizeBytes ?? 0
        };
      }
    } catch (err) {
      result = {
        record,
        status: "failed",
        method: "error",
        branchDeleted: null,
        freedBytes: 0,
        message: err instanceof Error ? err.message : String(err)
      };
    }
    results.push(result);
    options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });
    if (options.pauseBetweenMs > 0 && i < targets.length - 1) {
      await yieldToEventLoop(options.pauseBetweenMs);
    }
  }
  if (!options.dryRun && !options.signal?.aborted) {
    for (const repoPath of reposToPrune) {
      await execCommand("git", ["-C", repoPath, "worktree", "prune"], {
        signal: options.signal,
        lowPriority: true,
        timeoutMs: 15000
      });
    }
    for (const pending of pendingBranchDeletes) {
      if (options.signal?.aborted)
        break;
      const deletedBranch = await tryDeleteMergedBranch(pending.mainRepoPath, pending.branch, pending.merged, options.signal);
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
    branchesDeleted
  };
}

// src/discovery.ts
import { existsSync as existsSync3, lstatSync, readFileSync as readFileSync2, realpathSync } from "node:fs";
import { lstat as lstat2, readdir as readdir2, readFile } from "node:fs/promises";
import path3 from "node:path";
function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return path3.resolve(target);
  }
}
function parseGitdirFileContent(content) {
  const firstLine = content.split(/\r?\n/, 1)[0]?.trim();
  if (!firstLine)
    return null;
  const match = /^gitdir:\s*(.+)$/i.exec(firstLine);
  return match ? match[1].trim() : null;
}
function isWorktreeGitdirPath(gitdirPath) {
  const normalized = gitdirPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.includes("/.git/modules/") || normalized.includes("/modules/")) {
    return false;
  }
  const parts = normalized.split("/");
  return parts.length >= 2 && parts[parts.length - 2] === "worktrees";
}
function deriveMainRepoFromGitdir(gitdir) {
  const commondirFile = path3.join(gitdir, "commondir");
  if (existsSync3(commondirFile)) {
    try {
      const rel = readFileSync2(commondirFile, "utf8").trim();
      const commonDir = path3.resolve(gitdir, rel);
      if (path3.basename(commonDir) === ".git") {
        return path3.dirname(commonDir);
      }
      return commonDir;
    } catch {}
  }
  const normalized = gitdir.replace(/\\/g, "/").replace(/\/+$/, "");
  const marker = "/.git/worktrees/";
  const idx = normalized.lastIndexOf(marker);
  if (idx !== -1) {
    return normalized.slice(0, idx) || "/";
  }
  const bareMarker = "/worktrees/";
  const bareIdx = normalized.lastIndexOf(bareMarker);
  if (bareIdx !== -1) {
    return normalized.slice(0, bareIdx) || "/";
  }
  return null;
}
function stripTrailingGitSuffix(gitFilePath) {
  const normalized = gitFilePath.replace(/[/\\]+$/, "");
  if (path3.basename(normalized) === ".git") {
    return path3.dirname(normalized);
  }
  return normalized;
}
function isExcluded(dirPath, dirName, excludeNames, excludePaths) {
  if (excludeNames.has(dirName))
    return true;
  const normalized = path3.resolve(dirPath);
  for (const prefix of excludePaths) {
    if (normalized === prefix || normalized.startsWith(prefix + path3.sep)) {
      return true;
    }
  }
  return false;
}
async function discoverWorktrees(options) {
  const excludeNames = new Set(DEFAULT_EXCLUDE_DIR_NAMES);
  const excludePaths = [];
  for (const entry of options.excludes) {
    const trimmed = entry.trim();
    if (!trimmed)
      continue;
    if (trimmed.includes("/") || trimmed.includes("\\")) {
      excludePaths.push(path3.resolve(trimmed));
    } else {
      excludeNames.add(trimmed);
    }
  }
  const discovered = new Map;
  const visitedRealDirs = new Set;
  const inspectedMainGitDirs = new Set;
  const addRecord = (record) => {
    const existing = discovered.get(record.id);
    if (!existing) {
      discovered.set(record.id, record);
      return;
    }
    if (existing.kind === "orphan" && record.kind === "linked") {
      discovered.set(record.id, record);
    }
  };
  const inspectRepoWorktreesDir = async (gitDir, mainRepoPath) => {
    const realGitDir = safeRealpath(gitDir);
    if (inspectedMainGitDirs.has(realGitDir))
      return;
    inspectedMainGitDirs.add(realGitDir);
    const worktreesMetaDir = path3.join(realGitDir, "worktrees");
    if (!existsSync3(worktreesMetaDir))
      return;
    let entries;
    try {
      entries = await readdir2(worktreesMetaDir);
    } catch {
      return;
    }
    for (const wtName of entries) {
      if (options.signal?.aborted)
        return;
      const metaDir = path3.join(worktreesMetaDir, wtName);
      try {
        const metaStat = await lstat2(metaDir);
        if (!metaStat.isDirectory())
          continue;
      } catch {
        continue;
      }
      const gitdirPtrFile = path3.join(metaDir, "gitdir");
      if (!existsSync3(gitdirPtrFile))
        continue;
      let targetGitFileRaw = "";
      try {
        targetGitFileRaw = (await readFile(gitdirPtrFile, "utf8")).trim();
      } catch {
        continue;
      }
      if (!targetGitFileRaw)
        continue;
      const resolvedGitFile = path3.isAbsolute(targetGitFileRaw) ? path3.resolve(targetGitFileRaw) : path3.resolve(metaDir, targetGitFileRaw);
      const wtPath = stripTrailingGitSuffix(resolvedGitFile);
      const canonicalWtPath = existsSync3(wtPath) ? safeRealpath(wtPath) : wtPath;
      const lockedFile = path3.join(metaDir, "locked");
      let locked = false;
      let lockReason = null;
      if (existsSync3(lockedFile)) {
        locked = true;
        try {
          lockReason = (await readFile(lockedFile, "utf8")).trim() || null;
        } catch {
          lockReason = null;
        }
      }
      const wtExists = existsSync3(wtPath) && existsSync3(resolvedGitFile);
      if (wtExists) {
        addRecord({
          id: `path:${canonicalWtPath}`,
          kind: "linked",
          path: canonicalWtPath,
          gitdir: metaDir,
          mainRepoPath: safeRealpath(mainRepoPath),
          worktreeName: wtName,
          locked,
          lockReason,
          prunableReason: null
        });
      } else {
        addRecord({
          id: `prunable:${realGitDir}::${wtName}`,
          kind: "prunable",
          path: wtPath,
          gitdir: metaDir,
          mainRepoPath: safeRealpath(mainRepoPath),
          worktreeName: wtName,
          locked,
          lockReason,
          prunableReason: "worktree directory missing"
        });
      }
    }
  };
  const inspectDotGitFile = async (wtDir, dotGitPath) => {
    let content = "";
    try {
      content = await readFile(dotGitPath, "utf8");
    } catch {
      return;
    }
    const rawGitdir = parseGitdirFileContent(content);
    if (!rawGitdir)
      return;
    const resolvedGitdir = path3.isAbsolute(rawGitdir) ? path3.resolve(rawGitdir) : path3.resolve(wtDir, rawGitdir);
    if (!isWorktreeGitdirPath(resolvedGitdir)) {
      return;
    }
    const canonicalWtPath = safeRealpath(wtDir);
    const worktreeName = path3.basename(resolvedGitdir);
    const mainRepoPath = deriveMainRepoFromGitdir(resolvedGitdir);
    const gitdirExists = existsSync3(resolvedGitdir);
    if (gitdirExists && mainRepoPath && existsSync3(mainRepoPath)) {
      const mainGitDir = existsSync3(path3.join(mainRepoPath, ".git")) ? path3.join(mainRepoPath, ".git") : mainRepoPath;
      await inspectRepoWorktreesDir(mainGitDir, mainRepoPath);
      if (!discovered.has(`path:${canonicalWtPath}`)) {
        const lockedFile = path3.join(resolvedGitdir, "locked");
        let locked = false;
        let lockReason = null;
        if (existsSync3(lockedFile)) {
          locked = true;
          try {
            lockReason = (await readFile(lockedFile, "utf8")).trim() || null;
          } catch {
            lockReason = null;
          }
        }
        addRecord({
          id: `path:${canonicalWtPath}`,
          kind: "linked",
          path: canonicalWtPath,
          gitdir: safeRealpath(resolvedGitdir),
          mainRepoPath: safeRealpath(mainRepoPath),
          worktreeName,
          locked,
          lockReason,
          prunableReason: null
        });
      }
    } else {
      addRecord({
        id: `path:${canonicalWtPath}`,
        kind: "orphan",
        path: canonicalWtPath,
        gitdir: resolvedGitdir,
        mainRepoPath,
        worktreeName,
        locked: false,
        lockReason: null,
        prunableReason: null
      });
    }
  };
  const queue = [];
  for (const root of options.roots) {
    const resolved = path3.resolve(root);
    if (!existsSync3(resolved))
      continue;
    try {
      const stat = lstatSync(resolved);
      if (!stat.isDirectory())
        continue;
    } catch {
      continue;
    }
    const real = safeRealpath(resolved);
    if (!visitedRealDirs.has(real)) {
      visitedRealDirs.add(real);
      queue.push({ dir: real, depth: 0 });
    }
  }
  let dirsScanned = 0;
  let activeWorkers = 0;
  await new Promise((resolveAll) => {
    const concurrency = Math.max(1, options.concurrency);
    const scheduleNext = () => {
      if (options.signal?.aborted) {
        if (activeWorkers === 0)
          resolveAll();
        return;
      }
      while (activeWorkers < concurrency && queue.length > 0) {
        const next = queue.pop();
        activeWorkers++;
        processDir(next).finally(() => {
          activeWorkers--;
          if (queue.length === 0 && activeWorkers === 0) {
            resolveAll();
          } else {
            scheduleNext();
          }
        });
      }
      if (queue.length === 0 && activeWorkers === 0) {
        resolveAll();
      }
    };
    const processDir = async ({ dir, depth }) => {
      if (options.signal?.aborted)
        return;
      dirsScanned++;
      if (dirsScanned % 40 === 0) {
        options.onProgress?.({
          phase: "discovering",
          dirsScanned,
          foundCount: discovered.size,
          currentDir: dir
        });
        await yieldToEventLoop(0);
      }
      let entries;
      try {
        entries = await readdir2(dir, { withFileTypes: true });
      } catch {
        return;
      }
      let hasDotGit = false;
      let isLinkedWorktreeDir = false;
      let looksLikeBareRepo = false;
      let hasHead = false;
      let hasObjects = false;
      let hasWorktreesDir = false;
      for (const entry of entries) {
        if (entry.name === ".git") {
          hasDotGit = true;
          const dotGitPath = path3.join(dir, ".git");
          if (entry.isFile()) {
            isLinkedWorktreeDir = true;
            await inspectDotGitFile(dir, dotGitPath);
          } else if (entry.isDirectory()) {
            await inspectRepoWorktreesDir(dotGitPath, dir);
          } else if (entry.isSymbolicLink()) {
            try {
              const st = lstatSync(safeRealpath(dotGitPath));
              if (st.isFile()) {
                isLinkedWorktreeDir = true;
                await inspectDotGitFile(dir, dotGitPath);
              } else if (st.isDirectory()) {
                await inspectRepoWorktreesDir(dotGitPath, dir);
              }
            } catch {}
          }
        } else if (entry.name === "HEAD" && entry.isFile()) {
          hasHead = true;
        } else if (entry.name === "objects" && entry.isDirectory()) {
          hasObjects = true;
        } else if (entry.name === "worktrees" && entry.isDirectory()) {
          hasWorktreesDir = true;
        }
      }
      looksLikeBareRepo = !hasDotGit && hasHead && hasObjects && hasWorktreesDir;
      if (looksLikeBareRepo) {
        await inspectRepoWorktreesDir(dir, dir);
      }
      if (depth >= options.maxDepth || looksLikeBareRepo) {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory())
          continue;
        if (entry.name === ".git")
          continue;
        if (isLinkedWorktreeDir && !entry.name.startsWith("."))
          continue;
        const childPath = path3.join(dir, entry.name);
        if (isExcluded(childPath, entry.name, excludeNames, excludePaths)) {
          continue;
        }
        const realChild = safeRealpath(childPath);
        if (visitedRealDirs.has(realChild))
          continue;
        visitedRealDirs.add(realChild);
        queue.push({ dir: realChild, depth: depth + 1 });
      }
    };
    scheduleNext();
  });
  options.onProgress?.({
    phase: "discovering",
    dirsScanned,
    foundCount: discovered.size,
    currentDir: ""
  });
  return Array.from(discovered.values()).sort((a, b) => a.path.localeCompare(b.path));
}

// src/format.ts
import os2 from "node:os";
import path4 from "node:path";

// src/theme.ts
var DARK_PALETTE = {
  name: "dark",
  reset: "\x1B[0m",
  bold: "\x1B[1m",
  dim: "\x1B[2m",
  fgStrong: "\x1B[38;5;255m",
  fgText: "\x1B[39m",
  fgAccent: "\x1B[38;5;81m",
  fgSafe: "\x1B[38;5;78m",
  fgWarn: "\x1B[38;5;221m",
  fgRisk: "\x1B[38;5;203m",
  fgSearch: "\x1B[38;5;141m",
  fgMuted: "\x1B[38;5;245m",
  fgRule: "\x1B[38;5;240m",
  bgCursor: "\x1B[48;5;237m",
  bgRange: "\x1B[48;5;235m"
};
var LIGHT_PALETTE = {
  name: "light",
  reset: "\x1B[0m",
  bold: "\x1B[1m",
  dim: "\x1B[2m",
  fgStrong: "\x1B[38;5;234m",
  fgText: "\x1B[39m",
  fgAccent: "\x1B[38;5;24m",
  fgSafe: "\x1B[38;5;28m",
  fgWarn: "\x1B[38;5;130m",
  fgRisk: "\x1B[38;5;160m",
  fgSearch: "\x1B[38;5;55m",
  fgMuted: "\x1B[38;5;241m",
  fgRule: "\x1B[38;5;250m",
  bgCursor: "\x1B[48;5;253m",
  bgRange: "\x1B[48;5;254m"
};
function getTuiPalette(theme) {
  return theme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
}
function parseOsc11Luminance(response) {
  const match = /\]11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/.exec(response);
  if (!match)
    return null;
  const normalizeChannel = (hex) => {
    const maxVal = Math.pow(16, hex.length) - 1;
    return parseInt(hex, 16) / maxVal;
  };
  const r = normalizeChannel(match[1]);
  const g = normalizeChannel(match[2]);
  const b = normalizeChannel(match[3]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function detectThemeFromEnv(env = process.env) {
  const override = env.WTSWEEP_THEME?.toLowerCase();
  if (override === "dark" || override === "light") {
    return override;
  }
  const colorFgBg = env.COLORFGBG;
  if (colorFgBg) {
    const parts = colorFgBg.split(";").map((p) => Number(p.trim()));
    const bg = parts[parts.length - 1];
    if (Number.isFinite(bg)) {
      if (bg === 7 || bg === 15)
        return "light";
      if (bg >= 0 && bg <= 6 || bg === 8)
        return "dark";
    }
  }
  return null;
}
async function resolveTerminalTheme(configured, timeoutMs = 90) {
  if (configured === "dark" || configured === "light") {
    return configured;
  }
  const envHint = detectThemeFromEnv();
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return envHint ?? "dark";
  }
  const oscResult = await queryOsc11Theme(timeoutMs);
  if (oscResult)
    return oscResult;
  return envHint ?? "dark";
}
function queryOsc11Theme(timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const wasRaw = process.stdin.isRaw;
    const finish = (theme) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      try {
        process.stdin.setRawMode(Boolean(wasRaw));
      } catch {}
      if (!wasRaw) {
        process.stdin.pause();
      }
      resolve(theme);
    };
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const lum = parseOsc11Luminance(buffer);
      if (lum !== null) {
        finish(lum > 0.5 ? "light" : "dark");
        return;
      }
      if (buffer.includes("\x07") || buffer.includes("\x1B\\")) {
        finish(null);
      }
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref();
    try {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on("data", onData);
      process.stdout.write("\x1B]11;?\x07");
    } catch {
      finish(null);
    }
  });
}

// src/format.ts
var useColor = process.stdout.isTTY && process.env.NO_COLOR === undefined && process.env.FORCE_COLOR !== "0";
var ansi = {
  reset: useColor ? "\x1B[0m" : "",
  bold: useColor ? "\x1B[1m" : "",
  dim: useColor ? "\x1B[2m" : "",
  red: useColor ? "\x1B[31m" : "",
  green: useColor ? "\x1B[32m" : "",
  yellow: useColor ? "\x1B[33m" : "",
  blue: useColor ? "\x1B[34m" : "",
  magenta: useColor ? "\x1B[35m" : "",
  cyan: useColor ? "\x1B[36m" : "",
  gray: useColor ? "\x1B[90m" : "",
  bgBlue: useColor ? "\x1B[44m" : "",
  white: useColor ? "\x1B[37m" : ""
};
function tableTierColor(tier, theme) {
  if (!useColor)
    return "";
  if (theme === "light") {
    if (tier === "safe")
      return "\x1B[38;5;28m";
    if (tier === "caution")
      return "\x1B[38;5;130m";
    return "\x1B[38;5;160m";
  }
  if (tier === "safe")
    return "\x1B[38;5;78m";
  if (tier === "caution")
    return "\x1B[38;5;221m";
  return "\x1B[38;5;203m";
}
function formatBytes(bytes) {
  if (bytes === null)
    return "...";
  if (bytes < 1024)
    return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}
function formatRelativeTime(timestampMs, nowMs = Date.now()) {
  if (timestampMs === null)
    return "-";
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60)
    return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60)
    return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24)
    return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30)
    return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12)
    return `${diffMonths}mo ago`;
  const diffYears = Math.floor(diffDays / 365);
  return `${diffYears}y ago`;
}
function shortenHome(targetPath) {
  const home = os2.homedir();
  if (!home)
    return targetPath;
  if (targetPath === home)
    return "~";
  if (targetPath.startsWith(home + path4.sep)) {
    return `~${targetPath.slice(home.length)}`;
  }
  return targetPath;
}
function statusSummary(record) {
  if (record.kind === "prunable")
    return "prunable";
  if (record.kind === "orphan")
    return "orphan";
  const parts = [];
  if (record.locked)
    parts.push("locked");
  if (record.dirty) {
    const dirtyParts = [];
    if (record.modifiedCount > 0)
      dirtyParts.push(`${record.modifiedCount}M`);
    if (record.untrackedCount > 0)
      dirtyParts.push(`${record.untrackedCount}U`);
    parts.push(`dirty(${dirtyParts.join(",") || "?"})`);
  } else {
    parts.push("clean");
  }
  if (record.merged === true) {
    parts.push("merged");
  } else if (record.merged === false) {
    parts.push(record.aheadCount ? `ahead:${record.aheadCount}` : "unmerged");
  }
  return parts.join(" ");
}
function truncate(str, maxWidth) {
  if (maxWidth <= 0)
    return "";
  if (str.length <= maxWidth)
    return str;
  if (maxWidth === 1)
    return "…";
  return `${str.slice(0, maxWidth - 1)}…`;
}
function truncateMiddle(str, maxWidth) {
  if (maxWidth <= 0)
    return "";
  if (str.length <= maxWidth)
    return str;
  if (maxWidth <= 3)
    return truncate(str, maxWidth);
  const tailLen = Math.max(6, Math.floor((maxWidth - 1) * 0.45));
  const headLen = Math.max(1, maxWidth - 1 - tailLen);
  if (headLen + 1 + tailLen > maxWidth) {
    return truncate(str, maxWidth);
  }
  return `${str.slice(0, headLen)}…${str.slice(str.length - tailLen)}`;
}
function padRight(str, width) {
  if (str.length >= width)
    return str.slice(0, width);
  return str + " ".repeat(width - str.length);
}
function padLeft(str, width) {
  if (str.length >= width)
    return str.slice(0, width);
  return " ".repeat(width - str.length) + str;
}
function formatTable(records, themeHint) {
  if (records.length === 0) {
    return "No git worktrees found.";
  }
  const theme = themeHint ?? detectThemeFromEnv() ?? "dark";
  const headers = ["SAFETY", "KIND", "REPO", "BRANCH", "STATE", "AGE", "SIZE", "PATH"];
  const rows = records.map((r) => [
    r.safety.toUpperCase(),
    r.kind,
    r.mainRepoName,
    r.branch ?? (r.headSha ? `detached@${r.headSha}` : "-"),
    statusSummary(r),
    formatRelativeTime(r.lastActiveMs),
    r.kind === "prunable" ? "0 B" : r.sizeBytes === null ? "-" : formatBytes(r.sizeBytes),
    shortenHome(r.path) + (r.sourceHint ? ` [${r.sourceHint}]` : "")
  ]);
  const widths = headers.map((h, i) => Math.min(i === 7 ? 72 : 28, Math.max(h.length, ...rows.map((row) => row[i].length))));
  const formatRow = (cols) => cols.map((col, idx) => padRight(truncate(col, widths[idx]), widths[idx])).join("  ");
  const lines = [
    formatRow(headers),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map((row) => {
      const line = formatRow(row);
      if (!useColor)
        return line;
      const tier = row[0].toLowerCase();
      const color = tableTierColor(tier, theme);
      return `${color}${padRight(row[0], widths[0])}${ansi.reset}${line.slice(widths[0])}`;
    })
  ];
  const totalBytes = records.reduce((acc, r) => acc + (r.sizeBytes ?? 0), 0);
  const hasUnknownSizes = records.some((r) => r.kind !== "prunable" && r.sizeBytes === null);
  const safeCount = records.filter((r) => r.safety === "safe").length;
  const cautionCount = records.filter((r) => r.safety === "caution").length;
  const dangerCount = records.filter((r) => r.safety === "danger").length;
  lines.push("");
  lines.push(`Total: ${records.length} worktrees (safe: ${safeCount}, caution: ${cautionCount}, danger: ${dangerCount}) | Disk usage: ${hasUnknownSizes && totalBytes === 0 ? "skipped (--no-size)" : formatBytes(totalBytes)}`);
  return lines.join(`
`);
}

// src/inspector.ts
import { existsSync as existsSync4 } from "node:fs";
import { lstat as lstat3, readdir as readdir3, readFile as readFile2 } from "node:fs/promises";
import os3 from "node:os";
import path5 from "node:path";

// src/safety.ts
function classifySafety(record) {
  const reasons = [];
  if (record.locked) {
    reasons.push("locked");
  }
  if (record.dirty) {
    const parts = [];
    if (record.modifiedCount > 0)
      parts.push(`${record.modifiedCount} modified`);
    if (record.untrackedCount > 0)
      parts.push(`${record.untrackedCount} untracked`);
    reasons.push(parts.length > 0 ? parts.join(", ") : "uncommitted changes");
  }
  if (record.locked || record.dirty) {
    return { safety: "danger", reasons };
  }
  if (record.kind === "prunable") {
    reasons.push("prunable metadata (directory missing)");
    return { safety: "safe", reasons };
  }
  if (record.kind === "orphan") {
    reasons.push("orphan worktree (main repo missing)");
    return { safety: "caution", reasons };
  }
  if (record.merged === false) {
    reasons.push(record.aheadCount && record.aheadCount > 0 ? `unmerged (${record.aheadCount} ahead)` : "unmerged commits");
    return { safety: "caution", reasons };
  }
  if (record.aheadCount !== null && record.aheadCount > 0) {
    reasons.push(`${record.aheadCount} ahead of upstream/base`);
    return { safety: "caution", reasons };
  }
  if (record.merged === true) {
    reasons.push("clean & merged");
    return { safety: "safe", reasons };
  }
  reasons.push("clean (merge status unknown)");
  return { safety: "caution", reasons };
}
function parseDurationMs(spec) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h|d|w)\s*$/i.exec(spec);
  if (!match)
    return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0)
    return null;
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60000,
    h: 3600000,
    d: 86400000,
    w: 7 * 86400000
  };
  return Math.round(num * multipliers[unit]);
}
function filterRecords(records, options) {
  const mode = options.mode ?? "all";
  const query = options.query?.trim().toLowerCase() ?? "";
  const olderThanMs = options.olderThanMs ?? null;
  const nowMs = options.nowMs ?? Date.now();
  return records.filter((r) => {
    if (mode === "safe" && r.safety !== "safe")
      return false;
    if (mode === "caution" && r.safety !== "caution")
      return false;
    if (mode === "danger" && r.safety !== "danger")
      return false;
    if (mode === "dirty" && !r.dirty)
      return false;
    if (mode === "prunable" && r.kind !== "prunable")
      return false;
    if (mode === "orphan" && r.kind !== "orphan")
      return false;
    if (olderThanMs !== null && olderThanMs > 0) {
      if (r.lastActiveMs === null)
        return false;
      if (nowMs - r.lastActiveMs < olderThanMs)
        return false;
    }
    if (query.length > 0) {
      const haystack = [
        r.path,
        r.mainRepoName,
        r.mainRepoPath ?? "",
        r.branch ?? "",
        r.sourceHint ?? "",
        r.kind,
        r.safety
      ].join(" ").toLowerCase();
      if (!haystack.includes(query))
        return false;
    }
    return true;
  });
}
var SAFETY_ORDER = {
  safe: 0,
  caution: 1,
  danger: 2
};
function sortRecords(records, field) {
  const copy = [...records];
  copy.sort((a, b) => {
    switch (field) {
      case "safety": {
        const diff = SAFETY_ORDER[a.safety] - SAFETY_ORDER[b.safety];
        if (diff !== 0)
          return diff;
        return (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
      }
      case "size":
        return (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
      case "age":
        return (a.lastActiveMs ?? Number.MAX_SAFE_INTEGER) - (b.lastActiveMs ?? Number.MAX_SAFE_INTEGER);
      case "repo": {
        const repoCmp = a.mainRepoName.localeCompare(b.mainRepoName);
        if (repoCmp !== 0)
          return repoCmp;
        return a.path.localeCompare(b.path);
      }
      case "path":
      default:
        return a.path.localeCompare(b.path);
    }
  });
  return copy;
}

// src/inspector.ts
var KNOWN_SOURCE_SEGMENTS = [
  [/^\.claude$/i, "claude"],
  [/^\.codex$/i, "codex"],
  [/^\.paseo$/i, "paseo"],
  [/^\.cursor$/i, "cursor"],
  [/^\.gemini$/i, "gemini"],
  [/^\.windsurf$/i, "windsurf"],
  [/^\.aider$/i, "aider"],
  [/^\.super\.engineering$/i, "super.eng"],
  [/^\.worktrees?$/i, "worktrees"]
];
function detectSourceHint(wtPath) {
  const normalized = wtPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  for (const seg of segments) {
    for (const [pattern, label] of KNOWN_SOURCE_SEGMENTS) {
      if (pattern.test(seg))
        return label;
    }
  }
  const tmpDir = os3.tmpdir().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.startsWith("/tmp/") || normalized.startsWith("/private/tmp/") || tmpDir && normalized.startsWith(`${tmpDir}/`)) {
    return "tmp";
  }
  const home = os3.homedir().replace(/\\/g, "/").replace(/\/+$/, "");
  if (home && normalized.startsWith(`${home}/.`)) {
    const rest = normalized.slice(home.length + 1);
    const firstSeg = rest.split("/", 1)[0];
    if (firstSeg && firstSeg.startsWith(".")) {
      return firstSeg.slice(1);
    }
  }
  return null;
}
async function safeMtimeMs(targetPath) {
  try {
    const st = await lstat3(targetPath);
    return st.mtimeMs;
  } catch {
    return null;
  }
}
async function readHeadMetadata(gitdir) {
  if (!gitdir)
    return { branch: null, headSha: null, detached: false };
  try {
    const raw = (await readFile2(path5.join(gitdir, "HEAD"), "utf8")).trim();
    if (raw.startsWith("ref:")) {
      const ref = raw.slice(4).trim();
      const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      return { branch, headSha: null, detached: false };
    }
    if (/^[0-9a-f]{7,40}$/i.test(raw)) {
      return { branch: null, headSha: raw.slice(0, 7), detached: true };
    }
  } catch {}
  return { branch: null, headSha: null, detached: false };
}
async function resolveDefaultBaseRef(mainRepoPath, cache, signal) {
  if (cache.has(mainRepoPath)) {
    return cache.get(mainRepoPath) ?? null;
  }
  const candidates = [
    "refs/remotes/origin/HEAD",
    "refs/heads/main",
    "refs/heads/master",
    "refs/remotes/origin/main",
    "refs/remotes/origin/master"
  ];
  let resolved = null;
  const originHead = await execCommand("git", ["-C", mainRepoPath, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { signal, timeoutMs: 5000 });
  if (originHead.exitCode === 0 && originHead.stdout.trim()) {
    resolved = originHead.stdout.trim();
  }
  if (!resolved) {
    for (const ref of candidates.slice(1)) {
      const check = await execCommand("git", ["-C", mainRepoPath, "rev-parse", "--verify", "--quiet", ref], { signal, timeoutMs: 5000 });
      if (check.exitCode === 0) {
        resolved = ref.replace(/^refs\/(heads|remotes)\//, "");
        break;
      }
    }
  }
  if (!resolved) {
    const headCheck = await execCommand("git", ["-C", mainRepoPath, "rev-parse", "--verify", "--quiet", "HEAD"], { signal, timeoutMs: 5000 });
    if (headCheck.exitCode === 0) {
      resolved = "HEAD";
    }
  }
  cache.set(mainRepoPath, resolved);
  return resolved;
}
async function inspectWorktrees(discovered, options) {
  const baseRefCache = new Map;
  let completed = 0;
  return mapWithConcurrency(discovered, options.concurrency, async (raw) => {
    const record = await inspectSingleWorktree(raw, baseRefCache, options.signal);
    completed++;
    options.onProgress?.({
      phase: "inspecting",
      completed,
      total: discovered.length,
      currentPath: raw.path
    });
    return record;
  }, options.signal);
}
async function inspectSingleWorktree(raw, baseRefCache, signal) {
  const mainRepoName = raw.mainRepoPath ? path5.basename(raw.mainRepoPath) || raw.mainRepoPath : "<unknown>";
  const sourceHint = detectSourceHint(raw.path);
  if (raw.kind === "prunable") {
    const headMeta = await readHeadMetadata(raw.gitdir);
    const lastActiveMs = raw.gitdir ? await safeMtimeMs(raw.gitdir) : null;
    let merged = null;
    let mergedInto = null;
    const targetRef = headMeta.branch ? `refs/heads/${headMeta.branch}` : headMeta.headSha;
    if (raw.mainRepoPath && existsSync4(raw.mainRepoPath) && targetRef) {
      const baseRef = await resolveDefaultBaseRef(raw.mainRepoPath, baseRefCache, signal);
      if (baseRef) {
        mergedInto = baseRef;
        const ancestorRes = await execCommand("git", ["-C", raw.mainRepoPath, "merge-base", "--is-ancestor", targetRef, baseRef], { signal, timeoutMs: 5000 });
        if (ancestorRes.exitCode === 0)
          merged = true;
        else if (ancestorRes.exitCode === 1)
          merged = false;
      }
    }
    const { safety, reasons } = classifySafety({
      kind: raw.kind,
      locked: raw.locked,
      dirty: false,
      modifiedCount: 0,
      untrackedCount: 0,
      merged,
      aheadCount: null
    });
    return {
      ...raw,
      mainRepoName,
      branch: headMeta.branch,
      headSha: headMeta.headSha,
      detached: headMeta.detached,
      dirty: false,
      modifiedCount: 0,
      untrackedCount: 0,
      merged,
      mergedInto,
      aheadCount: null,
      behindCount: null,
      lastCommitSubject: null,
      lastCommitTimeMs: null,
      lastActiveMs,
      sizeBytes: 0,
      sizeState: "done",
      safety,
      safetyReasons: reasons,
      sourceHint
    };
  }
  const dirMtime = await safeMtimeMs(raw.path);
  const indexMtime = raw.gitdir ? await safeMtimeMs(path5.join(raw.gitdir, "index")) : null;
  if (raw.kind === "orphan") {
    const headMeta = await readHeadMetadata(raw.gitdir && existsSync4(raw.gitdir) ? raw.gitdir : null);
    const { safety, reasons } = classifySafety({
      kind: "orphan",
      locked: false,
      dirty: false,
      modifiedCount: 0,
      untrackedCount: 0,
      merged: null,
      aheadCount: null
    });
    return {
      ...raw,
      mainRepoName,
      branch: headMeta.branch,
      headSha: headMeta.headSha,
      detached: headMeta.detached,
      dirty: false,
      modifiedCount: 0,
      untrackedCount: 0,
      merged: null,
      mergedInto: null,
      aheadCount: null,
      behindCount: null,
      lastCommitSubject: null,
      lastCommitTimeMs: null,
      lastActiveMs: indexMtime ?? dirMtime,
      sizeBytes: null,
      sizeState: "pending",
      safety,
      safetyReasons: reasons,
      sourceHint
    };
  }
  const [statusRes, branchRes, logRes] = await Promise.all([
    execCommand("git", ["-C", raw.path, "status", "--porcelain=v1"], {
      signal,
      timeoutMs: 12000
    }),
    execCommand("git", ["-C", raw.path, "symbolic-ref", "--short", "-q", "HEAD"], {
      signal,
      timeoutMs: 5000
    }),
    execCommand("git", ["-C", raw.path, "log", "-1", "--format=%H%x00%ct%x00%s"], {
      signal,
      timeoutMs: 5000
    })
  ]);
  let modifiedCount = 0;
  let untrackedCount = 0;
  let dirty = false;
  if (statusRes.exitCode === 0) {
    const lines = statusRes.stdout.split(/\r?\n/).filter((l) => l.length > 0);
    for (const line of lines) {
      if (line.startsWith("??")) {
        untrackedCount++;
      } else {
        modifiedCount++;
      }
    }
    dirty = modifiedCount > 0 || untrackedCount > 0;
  }
  let branch = null;
  let detached = false;
  if (branchRes.exitCode === 0 && branchRes.stdout.trim()) {
    branch = branchRes.stdout.trim();
  } else {
    detached = true;
  }
  let fullHeadSha = null;
  let headSha = null;
  let lastCommitTimeMs = null;
  let lastCommitSubject = null;
  if (logRes.exitCode === 0 && logRes.stdout.trim()) {
    const [sha, ct, subject] = logRes.stdout.trimEnd().split("\x00");
    if (sha) {
      fullHeadSha = sha.trim();
      headSha = fullHeadSha.slice(0, 7);
    }
    if (ct && /^\d+$/.test(ct)) {
      lastCommitTimeMs = Number(ct) * 1000;
    }
    if (subject) {
      lastCommitSubject = subject.trim();
    }
  }
  let merged = null;
  let mergedInto = null;
  let aheadCount = null;
  let behindCount = null;
  if (raw.mainRepoPath && fullHeadSha) {
    const baseRef = await resolveDefaultBaseRef(raw.mainRepoPath, baseRefCache, signal);
    if (baseRef) {
      mergedInto = baseRef;
      const ancestorRes = await execCommand("git", ["-C", raw.mainRepoPath, "merge-base", "--is-ancestor", fullHeadSha, baseRef], { signal, timeoutMs: 5000 });
      if (ancestorRes.exitCode === 0) {
        merged = true;
      } else if (ancestorRes.exitCode === 1) {
        merged = false;
      }
    }
    let compareRef = null;
    if (branch) {
      const upstreamRes = await execCommand("git", ["-C", raw.path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], { signal, timeoutMs: 4000 });
      if (upstreamRes.exitCode === 0 && upstreamRes.stdout.trim()) {
        compareRef = upstreamRes.stdout.trim();
      }
    }
    if (!compareRef && baseRef) {
      compareRef = baseRef;
    }
    if (compareRef) {
      const revListRes = await execCommand("git", ["-C", raw.path, "rev-list", "--left-right", "--count", `${compareRef}...HEAD`], { signal, timeoutMs: 5000 });
      if (revListRes.exitCode === 0) {
        const parts = revListRes.stdout.trim().split(/\s+/);
        if (parts.length === 2) {
          const behind = Number(parts[0]);
          const ahead = Number(parts[1]);
          if (Number.isFinite(behind) && Number.isFinite(ahead)) {
            behindCount = behind;
            aheadCount = ahead;
          }
        }
      }
    }
  }
  const timestamps = [indexMtime, dirMtime, lastCommitTimeMs].filter((v) => typeof v === "number" && Number.isFinite(v));
  const lastActiveMs = timestamps.length > 0 ? Math.max(...timestamps) : null;
  const { safety, reasons } = classifySafety({
    kind: raw.kind,
    locked: raw.locked,
    dirty,
    modifiedCount,
    untrackedCount,
    merged,
    aheadCount
  });
  return {
    ...raw,
    mainRepoName,
    branch,
    headSha,
    detached,
    dirty,
    modifiedCount,
    untrackedCount,
    merged,
    mergedInto,
    aheadCount,
    behindCount,
    lastCommitSubject,
    lastCommitTimeMs,
    lastActiveMs,
    sizeBytes: null,
    sizeState: "pending",
    safety,
    safetyReasons: reasons,
    sourceHint
  };
}
async function estimateDirectorySize(dirPath, signal) {
  if (signal?.aborted)
    return null;
  if (process.platform !== "win32") {
    const res = await execCommand("du", ["-sk", dirPath], {
      signal,
      timeoutMs: 25000,
      lowPriority: true
    });
    if (res.aborted)
      return null;
    if (res.exitCode === 0) {
      const firstToken = res.stdout.trim().split(/\s+/, 1)[0];
      const kib = Number(firstToken);
      if (Number.isFinite(kib) && kib >= 0) {
        return kib * 1024;
      }
    }
  }
  let total = 0;
  const stack = [dirPath];
  let visited = 0;
  while (stack.length > 0) {
    if (signal?.aborted)
      return null;
    const current = stack.pop();
    visited++;
    if (visited % 150 === 0) {
      await yieldToEventLoop(0);
    }
    let entries;
    try {
      entries = await readdir3(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path5.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else {
        try {
          const st = await lstat3(fullPath);
          total += st.size;
        } catch {}
      }
    }
  }
  return total;
}
async function computeSizesInBackground(records, options) {
  const targets = records.filter((r) => r.kind !== "prunable" && r.sizeState === "pending");
  let completed = 0;
  await mapWithConcurrency(targets, options.concurrency, async (record) => {
    if (options.signal?.aborted)
      return;
    record.sizeState = "computing";
    const bytes = await estimateDirectorySize(record.path, options.signal);
    if (options.signal?.aborted) {
      record.sizeState = "skipped";
      return;
    }
    if (bytes === null) {
      record.sizeState = "error";
    } else {
      record.sizeBytes = bytes;
      record.sizeState = "done";
    }
    completed++;
    options.onUpdate?.(record, completed, targets.length);
  }, options.signal);
}

// src/tui.ts
import readline from "node:readline";
var FILTER_ORDER = ["all", "safe", "caution", "danger", "dirty", "prunable", "orphan"];
var SORT_ORDER = ["safety", "size", "age", "repo", "path"];
var SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
function createListState() {
  return {
    allRecords: [],
    visibleRecords: [],
    selectedIds: new Set,
    cursor: 0,
    scrollOffset: 0,
    visualAnchor: null,
    filterMode: "all",
    sortField: "safety",
    searchQuery: "",
    statusLine: "Initializing scan..."
  };
}
function refreshVisibleState(state) {
  const filtered = filterRecords(state.allRecords, { mode: state.filterMode, query: state.searchQuery });
  state.visibleRecords = sortRecords(filtered, state.sortField);
  if (state.visibleRecords.length === 0) {
    state.cursor = 0;
    state.scrollOffset = 0;
    state.visualAnchor = null;
  } else {
    state.cursor = Math.max(0, Math.min(state.cursor, state.visibleRecords.length - 1));
    if (state.visualAnchor !== null) {
      state.visualAnchor = Math.max(0, Math.min(state.visualAnchor, state.visibleRecords.length - 1));
    }
  }
}
function getVisualRangeBounds(anchor, cursor, length) {
  if (anchor === null || length <= 0)
    return null;
  const clampedAnchor = Math.max(0, Math.min(anchor, length - 1));
  const clampedCursor = Math.max(0, Math.min(cursor, length - 1));
  return {
    start: Math.min(clampedAnchor, clampedCursor),
    end: Math.max(clampedAnchor, clampedCursor)
  };
}
function commitVisualRange(state) {
  const bounds = getVisualRangeBounds(state.visualAnchor, state.cursor, state.visibleRecords.length);
  state.visualAnchor = null;
  if (!bounds)
    return { count: 0, selected: false };
  const range = state.visibleRecords.slice(bounds.start, bounds.end + 1);
  const allAlreadySelected = range.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of range) {
    if (allAlreadySelected)
      state.selectedIds.delete(rec.id);
    else
      state.selectedIds.add(rec.id);
  }
  return { count: range.length, selected: !allAlreadySelected };
}
function stepSelect(state, delta) {
  const len = state.visibleRecords.length;
  if (len === 0)
    return;
  if (state.visualAnchor !== null) {
    state.cursor = Math.max(0, Math.min(len - 1, state.cursor + delta));
    return;
  }
  const current = state.visibleRecords[state.cursor];
  if (current)
    state.selectedIds.add(current.id);
  state.cursor = Math.max(0, Math.min(len - 1, state.cursor + delta));
  const next = state.visibleRecords[state.cursor];
  if (next)
    state.selectedIds.add(next.id);
}
function selectSafeVisible(state) {
  let added = 0;
  for (const rec of state.visibleRecords) {
    if (rec.safety === "safe" && !state.selectedIds.has(rec.id)) {
      state.selectedIds.add(rec.id);
      added++;
    }
  }
  return added;
}
function toggleAllVisible(state) {
  state.visualAnchor = null;
  if (state.visibleRecords.length === 0)
    return { count: 0, selected: false };
  const allSelected = state.visibleRecords.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of state.visibleRecords) {
    if (allSelected)
      state.selectedIds.delete(rec.id);
    else
      state.selectedIds.add(rec.id);
  }
  return { count: state.visibleRecords.length, selected: !allSelected };
}
function invertVisibleSelection(state) {
  state.visualAnchor = null;
  let selectedCount = 0;
  for (const rec of state.visibleRecords) {
    if (state.selectedIds.has(rec.id)) {
      state.selectedIds.delete(rec.id);
    } else {
      state.selectedIds.add(rec.id);
      selectedCount++;
    }
  }
  return selectedCount;
}
function toggleRepoVisible(state) {
  const current = state.visibleRecords[state.cursor];
  if (!current)
    return null;
  state.visualAnchor = null;
  const repoKey = current.mainRepoPath ?? current.mainRepoName;
  const matching = state.visibleRecords.filter((rec) => (rec.mainRepoPath ?? rec.mainRepoName) === repoKey);
  const allSelected = matching.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of matching) {
    if (allSelected)
      state.selectedIds.delete(rec.id);
    else
      state.selectedIds.add(rec.id);
  }
  return { repoName: current.mainRepoName, count: matching.length, selected: !allSelected };
}
function resolveCleanTargets(state) {
  const bounds = getVisualRangeBounds(state.visualAnchor, state.cursor, state.visibleRecords.length);
  if (bounds) {
    for (const rec of state.visibleRecords.slice(bounds.start, bounds.end + 1)) {
      state.selectedIds.add(rec.id);
    }
    state.visualAnchor = null;
  }
  if (state.selectedIds.size > 0) {
    return {
      targets: state.allRecords.filter((rec) => state.selectedIds.has(rec.id)),
      fromCursor: false
    };
  }
  const current = state.visibleRecords[state.cursor];
  if (current) {
    return { targets: [current], fromCursor: true };
  }
  return { targets: [], fromCursor: false };
}
function pruneCleanedRecords(state, results) {
  const removedIds = new Set;
  for (const item of results) {
    if (item.status === "removed" || item.status === "trashed" || item.status === "pruned") {
      removedIds.add(item.record.id);
    }
  }
  if (removedIds.size > 0) {
    state.allRecords = state.allRecords.filter((rec) => !removedIds.has(rec.id));
    for (const id of removedIds) {
      state.selectedIds.delete(id);
    }
  }
  state.visualAnchor = null;
  refreshVisibleState(state);
  return removedIds.size;
}
async function runTui(options) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Interactive TUI requires a TTY terminal. Use `wtsweep scan` or `wtsweep clean` in scripts.");
  }
  let activeTheme = await resolveTerminalTheme(options.theme);
  let UI = getTuiPalette(activeTheme);
  let screen = "loading";
  const state = createListState();
  let spinnerTick = 0;
  let searchDraft = "";
  let searchQueryBeforeEdit = "";
  let trashMode = options.initialTrash;
  let deleteBranches = options.initialDeleteBranches;
  let confirmTargets = [];
  let confirmFromCursor = false;
  let confirmInput = "";
  let sizingProgress = { completed: 0, total: 0, active: false };
  let cleanProgress = { index: 0, total: 0, currentPath: "" };
  let cleanResults = [];
  let cleanSummary = null;
  let scanAbort = null;
  let sizeAbort = null;
  let cleanAbort = null;
  let closed = false;
  let renderQueued = false;
  const spinnerTimer = setInterval(() => {
    if (screen === "loading" || screen === "cleaning" || sizingProgress.active) {
      spinnerTick = (spinnerTick + 1) % SPINNER_FRAMES.length;
      requestRender();
    }
  }, 120);
  spinnerTimer.unref();
  const refreshVisible = () => {
    refreshVisibleState(state);
  };
  const requestRender = () => {
    if (closed || renderQueued)
      return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (!closed)
        render();
    });
  };
  const startScan = async () => {
    scanAbort?.abort();
    sizeAbort?.abort();
    scanAbort = new AbortController;
    sizeAbort = new AbortController;
    screen = "loading";
    state.allRecords = [];
    state.visibleRecords = [];
    state.selectedIds.clear();
    state.cursor = 0;
    state.scrollOffset = 0;
    state.visualAnchor = null;
    confirmTargets = [];
    confirmFromCursor = false;
    sizingProgress = { completed: 0, total: 0, active: false };
    state.statusLine = "Scanning directories for git worktrees...";
    requestRender();
    try {
      const discovered = await discoverWorktrees({
        roots: options.roots,
        excludes: options.excludes,
        maxDepth: options.config.maxDepth,
        concurrency: options.config.scanConcurrency,
        signal: scanAbort.signal,
        onProgress: (ev) => {
          if (ev.phase === "discovering") {
            state.statusLine = `Dirs scanned: ${ev.dirsScanned} │ Found: ${ev.foundCount} │ ${truncateMiddle(shortenHome(ev.currentDir), 48)}`;
            requestRender();
          }
        }
      });
      if (scanAbort.signal.aborted)
        return;
      state.statusLine = `Inspecting ${discovered.length} worktree(s)...`;
      requestRender();
      state.allRecords = await inspectWorktrees(discovered, {
        concurrency: options.config.scanConcurrency,
        signal: scanAbort.signal,
        onProgress: (ev) => {
          if (ev.phase === "inspecting") {
            state.statusLine = `Inspecting git status (${ev.completed}/${ev.total}): ${truncateMiddle(shortenHome(ev.currentPath), 48)}`;
            requestRender();
          }
        }
      });
      if (scanAbort.signal.aborted)
        return;
      refreshVisible();
      screen = "list";
      state.statusLine = `Scan complete`;
      requestRender();
      if (options.computeSize && state.allRecords.some((r) => r.kind !== "prunable")) {
        const sizeTargets = state.allRecords.filter((r) => r.kind !== "prunable");
        sizingProgress = { completed: 0, total: sizeTargets.length, active: true };
        requestRender();
        computeSizesInBackground(state.allRecords, {
          concurrency: options.config.sizeConcurrency,
          signal: sizeAbort.signal,
          onUpdate: (_rec, completed, total) => {
            sizingProgress = { completed, total, active: completed < total };
            if (state.sortField === "size" && state.visualAnchor === null)
              refreshVisible();
            requestRender();
          }
        }).then(() => {
          sizingProgress.active = false;
          if (state.sortField === "size" && state.visualAnchor === null)
            refreshVisible();
          requestRender();
        });
      }
    } catch (err) {
      if (!scanAbort.signal.aborted) {
        screen = "list";
        state.statusLine = `Scan error: ${err instanceof Error ? err.message : String(err)}`;
        requestRender();
      }
    }
  };
  const getSelectedRecords = () => state.allRecords.filter((r) => state.selectedIds.has(r.id));
  const startClean = async (targets, forceDanger) => {
    sizeAbort?.abort();
    cleanAbort = new AbortController;
    screen = "cleaning";
    cleanResults = [];
    cleanSummary = null;
    cleanProgress = { index: 0, total: targets.length, currentPath: "" };
    requestRender();
    cleanSummary = await cleanWorktrees(targets, {
      trash: trashMode,
      deleteBranches,
      force: forceDanger,
      dryRun: false,
      concurrency: options.config.deleteConcurrency,
      pauseBetweenMs: 60,
      signal: cleanAbort.signal,
      onProgress: (ev) => {
        if (ev.type === "start") {
          cleanProgress = { index: ev.index, total: ev.total, currentPath: ev.record.path };
        } else {
          cleanResults.push(ev.result);
        }
        requestRender();
      }
    });
    screen = "summary";
    requestRender();
  };
  const cleanupTerminal = () => {
    if (closed)
      return;
    closed = true;
    clearInterval(spinnerTimer);
    scanAbort?.abort();
    sizeAbort?.abort();
    cleanAbort?.abort();
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {}
      process.stdin.pause();
    }
    process.stdout.write("\x1B[?25h\x1B[?1049l");
  };
  const render = () => {
    const cols = Math.max(64, process.stdout.columns || 100);
    const rows = Math.max(18, process.stdout.rows || 30);
    const frameLines = [];
    const selected = getSelectedRecords();
    const selectedBytes = selected.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
    const totalBytes = state.allRecords.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
    const safeCount = state.allRecords.filter((r) => r.safety === "safe").length;
    const warnCount = state.allRecords.filter((r) => r.safety === "caution").length;
    const riskCount = state.allRecords.filter((r) => r.safety === "danger").length;
    const pushLine = (line, bgSeq) => {
      frameLines.push(fitAnsiLine(line, cols, bgSeq));
    };
    const brand = `${UI.bold}${UI.fgAccent}wtsweep${UI.reset} ${UI.fgMuted}git worktree cleaner${UI.reset}`;
    const modePills = [
      `Selected ${UI.bold}${UI.fgAccent}${selected.length}${UI.reset} ${UI.fgMuted}(${formatBytes(selectedBytes)})${UI.reset}`,
      `Trash ${trashMode ? `${UI.fgSafe}ON${UI.reset}` : `${UI.fgMuted}OFF${UI.reset}`}`,
      `DelBranch ${deleteBranches ? `${UI.fgSafe}ON${UI.reset}` : `${UI.fgMuted}OFF${UI.reset}`}`,
      `Filter ${UI.fgWarn}${state.filterMode}${UI.reset}`,
      `Sort ${UI.fgWarn}${state.sortField}${UI.reset}`,
      `Theme ${UI.fgMuted}${activeTheme}${UI.reset}`
    ].join(` ${UI.fgRule}│${UI.reset} `);
    pushLine(`${brand}   ${modePills}`);
    if (screen === "loading") {
      pushLine(`${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${state.statusLine}`);
    } else if (screen === "search") {
      pushLine(`${UI.fgSearch}Search (live):${UI.reset} "${searchDraft}" ${UI.fgMuted}(${state.visibleRecords.length}/${state.allRecords.length} match · Enter apply · Esc cancel)${UI.reset}`);
    } else if (state.searchQuery) {
      pushLine(`${UI.fgSearch}Search:${UI.reset} "${state.searchQuery}" ${UI.fgMuted}(${state.visibleRecords.length}/${state.allRecords.length} shown · / edit · Esc clear)${UI.reset}`);
    } else {
      const counts = `${state.allRecords.length} worktrees (${UI.fgSafe}${safeCount} safe${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgWarn}${warnCount} warn${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgRisk}${riskCount} risk${UI.reset})`;
      const sizePart = !options.computeSize ? `${UI.fgMuted}sizing skipped (--no-size)${UI.reset}` : sizingProgress.active ? `${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${UI.fgMuted}sizing ${sizingProgress.completed}/${sizingProgress.total}${UI.reset}` : `${UI.fgMuted}disk ${formatBytes(totalBytes)}${UI.reset}`;
      const msgPart = state.statusLine && state.statusLine !== "Scan complete" ? ` ${UI.fgRule}│${UI.reset} ${UI.fgAccent}${state.statusLine}${UI.reset}` : "";
      pushLine(`${counts} ${UI.fgRule}│${UI.reset} ${sizePart}${msgPart}`);
    }
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
    if (screen === "loading") {
      pushLine("");
      pushLine(`  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} Discovering worktrees gently (nice -n 15)...${UI.reset}`);
      pushLine(`  ${UI.fgMuted}Roots: ${options.roots.map(shortenHome).join(", ")}${UI.reset}`);
      pushLine("");
      pushLine(`  ${UI.fgMuted}Press q or Ctrl+C to cancel${UI.reset}`);
      flushFrame(frameLines, rows, cols);
      return;
    }
    if (screen === "help") {
      pushLine("");
      pushLine(`  ${UI.bold}${UI.fgStrong}Keyboard Shortcuts${UI.reset}`);
      pushLine("");
      pushLine(`  ${UI.bold}${UI.fgAccent}Navigation${UI.reset}`);
      pushLine(`    ${UI.bold}↑ / ↓, k / j${UI.reset}        Move cursor up / down`);
      pushLine(`    ${UI.bold}PgUp / PgDn${UI.reset}         Move cursor by 10 rows`);
      pushLine(`    ${UI.bold}g / G, Home / End${UI.reset}   Jump to top / bottom`);
      pushLine("");
      pushLine(`  ${UI.bold}${UI.fgAccent}Quick Selection${UI.reset}`);
      pushLine(`    ${UI.bold}Space${UI.reset}               Toggle current row & step down`);
      pushLine(`    ${UI.bold}v${UI.reset}                   Start / commit range selection (move + Space/v or d)`);
      pushLine(`    ${UI.bold}J / K, Shift+↑↓${UI.reset}     Select & step down / up continuously`);
      pushLine(`    ${UI.bold}a${UI.reset}                   Select all safe visible items`);
      pushLine(`    ${UI.bold}V / Ctrl+a${UI.reset}          Select or deselect all visible items`);
      pushLine(`    ${UI.bold}m${UI.reset}                   Select or deselect all visible items in current repo`);
      pushLine(`    ${UI.bold}i${UI.reset}                   Invert selection in current view`);
      pushLine(`    ${UI.bold}A${UI.reset}                   Clear all selections`);
      pushLine("");
      pushLine(`  ${UI.bold}${UI.fgAccent}Cleanup & View${UI.reset}`);
      pushLine(`    ${UI.bold}d / ↵ / Del${UI.reset}         Clean selected items, visual range, or current row`);
      pushLine(`    ${UI.bold}/  f  s${UI.reset}             Live search · Cycle filter · Cycle sort`);
      pushLine(`    ${UI.bold}t  b  c  r${UI.reset}          Toggle Trash · DelBranch · Theme · Rescan`);
      while (frameLines.length < rows - 2)
        pushLine("");
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      pushLine(`  ${UI.fgMuted}Press Esc, ?, Space, or Enter to return to list${UI.reset}`);
      flushFrame(frameLines, rows, cols);
      return;
    }
    if (screen === "cleaning" || screen === "summary") {
      pushLine("");
      if (screen === "cleaning") {
        pushLine(`  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} Cleaning sequentially (${cleanProgress.index}/${cleanProgress.total})${UI.reset}`);
        pushLine(`  ${UI.fgMuted}${truncateMiddle(shortenHome(cleanProgress.currentPath), cols - 4)}${UI.reset}`);
      } else if (cleanSummary) {
        pushLine(`  ${UI.fgSafe}✓ Done${UI.reset}  Removed/Pruned: ${UI.bold}${cleanSummary.removedCount}${UI.reset}  │  Skipped: ${cleanSummary.skippedCount}  │  Failed: ${cleanSummary.failedCount}  │  Freed: ${UI.bold}${formatBytes(cleanSummary.freedBytes)}${UI.reset}`);
        if (cleanSummary.branchesDeleted.length > 0) {
          pushLine(`  ${UI.fgMuted}Deleted merged branches: ${cleanSummary.branchesDeleted.join(", ")}${UI.reset}`);
        }
      }
      pushLine("");
      const maxLogRows = Math.max(4, rows - frameLines.length - 3);
      const recent = cleanResults.slice(-maxLogRows);
      for (const item of recent) {
        const icon = item.status === "failed" ? `${UI.fgRisk}✕${UI.reset}` : item.status === "skipped" ? `${UI.fgWarn}↷${UI.reset}` : `${UI.fgSafe}✓${UI.reset}`;
        const detail = item.message ? ` ${UI.fgMuted}(${truncate(item.message, 32)})${UI.reset}` : "";
        pushLine(`  ${icon} ${padRight(item.status, 8)} ${truncateMiddle(shortenHome(item.record.path), Math.max(20, cols - 48))}${detail}`);
      }
      if (screen === "summary") {
        while (frameLines.length < rows - 2)
          pushLine("");
        pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
        pushLine(`  ${UI.bold}[Enter / Esc]${UI.reset} Back to list   ${UI.bold}[r]${UI.reset} Rescan   ${UI.bold}[q]${UI.reset} Quit`);
      }
      flushFrame(frameLines, rows, cols);
      return;
    }
    if (screen === "confirm") {
      const targetBytes = confirmTargets.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
      const dangerItems = confirmTargets.filter((r) => r.dirty || r.locked);
      const sourceNote = confirmFromCursor ? ` ${UI.fgMuted}(current row)${UI.reset}` : "";
      pushLine("");
      pushLine(`  ${UI.bold}${UI.fgStrong}Confirm Cleanup${UI.reset}`);
      pushLine(`  Targets: ${UI.bold}${confirmTargets.length}${UI.reset} worktree(s)${sourceNote}  │  Estimated space: ${UI.bold}${formatBytes(targetBytes)}${UI.reset}`);
      pushLine(`  Action:  ${trashMode ? `${UI.fgSafe}Move to OS Trash + prune${UI.reset}` : `${UI.fgRisk}Permanent Delete${UI.reset}`}${deleteBranches ? ` ${UI.fgMuted}+ delete merged branches${UI.reset}` : ""}`);
      pushLine("");
      const maxPreviewItems = Math.max(3, rows - 13);
      for (const item of confirmTargets.slice(0, maxPreviewItems)) {
        const tag = item.safety === "danger" ? `${UI.fgRisk}▲ risk${UI.reset}` : item.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgSafe}● safe${UI.reset}`;
        pushLine(`    ${tag}  ${truncateMiddle(shortenHome(item.path), Math.max(20, cols - 42))} ${UI.fgMuted}(${item.safetyReasons.join(", ")})${UI.reset}`);
      }
      if (confirmTargets.length > maxPreviewItems) {
        pushLine(`    ${UI.fgMuted}… and ${confirmTargets.length - maxPreviewItems} more${UI.reset}`);
      }
      while (frameLines.length < rows - 4)
        pushLine("");
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      if (dangerItems.length > 0) {
        pushLine(`  ${UI.fgRisk}${UI.bold}WARNING:${UI.reset} ${dangerItems.length} item(s) have uncommitted changes or are locked.`);
        pushLine(`  Type ${UI.bold}FORCE${UI.reset} + Enter to proceed, or Esc to cancel: ${confirmInput}_`);
      } else {
        pushLine(`  Press ${UI.bold}[y / Enter]${UI.reset} to confirm, or ${UI.bold}[n / Esc]${UI.reset} to cancel.`);
        pushLine("");
      }
      flushFrame(frameLines, rows, cols);
      return;
    }
    const topChromeLines = 4;
    const bottomChromeLines = 7;
    const listHeight = Math.max(4, rows - topChromeLines - bottomChromeLines);
    const repoW = cols >= 110 ? 18 : 15;
    const branchW = cols >= 120 ? 22 : 16;
    const stateW = 19;
    const ageW = 7;
    const sizeW = 8;
    const prefixW = 13;
    const gapsW = 5;
    const pathW = Math.max(14, cols - prefixW - repoW - branchW - stateW - ageW - sizeW - gapsW);
    pushLine(`  ${UI.fgMuted}SEL RISK   ${padRight("REPO", repoW)} ${padRight("BRANCH", branchW)} ${padRight("STATE", stateW)} ${padRight("AGE", ageW)} ${padLeft("SIZE", sizeW)} PATH${UI.reset}`);
    if (state.cursor < state.scrollOffset)
      state.scrollOffset = state.cursor;
    if (state.cursor >= state.scrollOffset + listHeight) {
      state.scrollOffset = state.cursor - listHeight + 1;
    }
    const rangeBounds = getVisualRangeBounds(state.visualAnchor, state.cursor, state.visibleRecords.length);
    if (state.visibleRecords.length === 0) {
      pushLine("");
      pushLine(`  ${UI.fgMuted}No worktrees match the current filter.${UI.reset}`);
      for (let i = 2;i < listHeight; i++)
        pushLine("");
    } else {
      for (let rowIdx = 0;rowIdx < listHeight; rowIdx++) {
        const idx = state.scrollOffset + rowIdx;
        if (idx >= state.visibleRecords.length) {
          pushLine("");
          continue;
        }
        const rec = state.visibleRecords[idx];
        const isCursor = idx === state.cursor;
        const isSelected = state.selectedIds.has(rec.id);
        const inRange = rangeBounds !== null && idx >= rangeBounds.start && idx <= rangeBounds.end;
        const cursorBar = isCursor ? `${UI.fgAccent}┃${UI.reset}` : inRange ? `${UI.fgAccent}▌${UI.reset}` : " ";
        const checkbox = isSelected ? `${UI.fgAccent}[●]${UI.reset}` : inRange ? `${UI.fgAccent}[◆]${UI.reset}` : `${UI.fgMuted}[ ]${UI.reset}`;
        const riskBadge = rec.safety === "safe" ? `${UI.fgSafe}● safe${UI.reset}` : rec.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgRisk}▲ risk${UI.reset}`;
        const repoCol = padRight(truncate(rec.mainRepoName, repoW), repoW);
        const branchRaw = rec.branch ?? (rec.headSha ? `@${rec.headSha}` : "-");
        const branchCol = padRight(truncate(branchRaw, branchW), branchW);
        const stateCol = padRight(truncate(statusSummary(rec), stateW), stateW);
        const ageCol = padRight(formatRelativeTime(rec.lastActiveMs), ageW);
        const sizeStr = rec.kind === "prunable" ? "0 B" : !options.computeSize && rec.sizeBytes === null ? "-" : formatBytes(rec.sizeBytes);
        const sizeCol = padLeft(sizeStr, sizeW);
        const hintTag = rec.sourceHint ? ` [${rec.sourceHint}]` : "";
        const shortPath = shortenHome(rec.path);
        const pathBudget = Math.max(8, pathW - hintTag.length);
        const pathDisplay = `${truncateMiddle(shortPath, pathBudget)}${hintTag ? `${UI.fgMuted}${hintTag}${UI.reset}` : ""}`;
        const line = `${cursorBar} ${checkbox} ${riskBadge} ${isCursor ? UI.fgStrong : UI.fgText}${repoCol} ${branchCol} ${UI.fgMuted}${stateCol}${UI.reset} ${isCursor ? UI.fgStrong : UI.fgText}${ageCol} ${sizeCol} ${pathDisplay}`;
        const rowBg = isCursor ? UI.bgCursor : inRange ? UI.bgRange : undefined;
        pushLine(line, rowBg);
      }
    }
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
    const current = state.visibleRecords[state.cursor];
    if (current) {
      const pos = `${state.cursor + 1}/${state.visibleRecords.length}`;
      const tierText = current.safety === "safe" ? `${UI.fgSafe}● safe${UI.reset}` : current.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgRisk}▲ risk${UI.reset}`;
      pushLine(`  ${UI.bold}${UI.fgAccent}Inspector${UI.reset} ${UI.fgMuted}[${pos}]${UI.reset}  ${tierText} ${UI.fgMuted}· ${current.safetyReasons.join(", ")}${UI.reset}`);
      pushLine(`  ${UI.fgMuted}Path  ${UI.reset} ${truncateMiddle(current.path, cols - 10)}`);
      pushLine(`  ${UI.fgMuted}Repo  ${UI.reset} ${truncateMiddle(shortenHome(current.mainRepoPath ?? "<missing>"), Math.floor(cols * 0.42))}  ${UI.fgMuted}Branch${UI.reset} ${truncate(current.branch ?? "(detached)", 24)}${current.headSha ? ` (${current.headSha})` : ""}  ${UI.fgMuted}Kind${UI.reset} ${current.kind}`);
      pushLine(`  ${UI.fgMuted}Commit${UI.reset} ${truncate(current.lastCommitSubject ?? "-", Math.floor(cols * 0.42))}  ${UI.fgMuted}Gitdir${UI.reset} ${truncateMiddle(shortenHome(current.gitdir ?? "-"), Math.max(16, Math.floor(cols * 0.35)))}`);
    } else {
      pushLine(`  ${UI.fgMuted}No worktree selected.${UI.reset}`);
      pushLine("");
      pushLine("");
      pushLine("");
    }
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
    if (screen === "search") {
      pushLine(`  ${UI.fgSearch}Search:${UI.reset} ${searchDraft}_  ${UI.fgMuted}(Enter apply · Ctrl+U clear · Esc cancel)${UI.reset}`);
    } else if (rangeBounds !== null) {
      const rangeCount = rangeBounds.end - rangeBounds.start + 1;
      pushLine(`  ${UI.fgAccent}${UI.bold}VISUAL (${rangeCount} in range)${UI.reset} ${UI.fgMuted}· ↑↓/jk/g/G Extend · Space/v Commit · d/↵ Clean · Esc Cancel${UI.reset}`);
    } else {
      const help = cols >= 120 ? "↑↓/jk Move · Space Sel · v Range · J/K Step · a Safe · V All · m Repo · i Inv · A Clr · / Find · d/↵ Del · ? Help · q" : cols >= 96 ? "Space Sel · v Range · a Safe · V All · A Clr · / Find · f Flt · s Sort · d/↵ Del · ? Help · q Quit" : "Space Sel · v Rng · a Safe · V All · A Clr · / Find · d/↵ Del · ? · q";
      pushLine(`  ${UI.fgMuted}${help}${UI.reset}`);
    }
    flushFrame(frameLines, rows, cols);
  };
  return new Promise((resolveDone) => {
    const exitTui = () => {
      cleanupTerminal();
      process.stdout.off("resize", requestRender);
      process.stdin.off("keypress", onKeypress);
      resolveDone();
    };
    const enterConfirm = () => {
      const resolved = resolveCleanTargets(state);
      if (resolved.targets.length === 0) {
        state.statusLine = "Nothing to clean";
        return;
      }
      confirmTargets = resolved.targets;
      confirmFromCursor = resolved.fromCursor;
      confirmInput = "";
      screen = "confirm";
    };
    const onKeypress = (str, key) => {
      if (key.ctrl && key.name === "c") {
        exitTui();
        return;
      }
      if (screen === "loading") {
        if (str === "q" || key.name === "escape") {
          exitTui();
        }
        return;
      }
      if (screen === "cleaning") {
        if (str === "q") {
          exitTui();
        }
        return;
      }
      if (screen === "help") {
        if (str === "?" || str === "q" || str === " " || key.name === "escape" || key.name === "return" || key.name === "enter") {
          screen = "list";
          requestRender();
        }
        return;
      }
      if (screen === "summary") {
        if (str === "q") {
          exitTui();
        } else if (str === "r") {
          startScan();
        } else if (key.name === "return" || key.name === "enter" || key.name === "escape" || str === " ") {
          const removed = pruneCleanedRecords(state, cleanResults);
          confirmTargets = [];
          confirmFromCursor = false;
          screen = "list";
          state.statusLine = cleanSummary ? `Cleaned ${removed} worktree(s) · Freed ${formatBytes(cleanSummary.freedBytes)}` : "Returned to list";
          requestRender();
        }
        return;
      }
      if (screen === "search") {
        if (key.name === "escape") {
          state.searchQuery = searchQueryBeforeEdit;
          state.visualAnchor = null;
          screen = "list";
          refreshVisible();
          requestRender();
        } else if (key.name === "return" || key.name === "enter") {
          state.searchQuery = searchDraft.trim();
          state.visualAnchor = null;
          screen = "list";
          refreshVisible();
          requestRender();
        } else if (key.ctrl && key.name === "u") {
          searchDraft = "";
          state.searchQuery = "";
          state.visualAnchor = null;
          refreshVisible();
          requestRender();
        } else if (key.name === "backspace") {
          searchDraft = searchDraft.slice(0, -1);
          state.searchQuery = searchDraft.trim();
          state.visualAnchor = null;
          refreshVisible();
          requestRender();
        } else if (str && !key.ctrl && !key.meta && str >= " ") {
          searchDraft += str;
          state.searchQuery = searchDraft.trim();
          state.visualAnchor = null;
          refreshVisible();
          requestRender();
        }
        return;
      }
      if (screen === "confirm") {
        const hasDanger = confirmTargets.some((r) => r.dirty || r.locked);
        if (key.name === "escape") {
          confirmInput = "";
          confirmTargets = [];
          confirmFromCursor = false;
          screen = "list";
          requestRender();
          return;
        }
        if (hasDanger) {
          if (key.name === "return" || key.name === "enter") {
            if (confirmInput.trim() === "FORCE") {
              confirmInput = "";
              startClean(confirmTargets, true);
            } else {
              confirmInput = "";
              confirmTargets = [];
              confirmFromCursor = false;
              screen = "list";
              state.statusLine = "Cancelled: confirmation did not match FORCE.";
              requestRender();
            }
          } else if (key.name === "backspace") {
            confirmInput = confirmInput.slice(0, -1);
            requestRender();
          } else if (str && !key.ctrl && !key.meta && str >= " ") {
            confirmInput += str;
            requestRender();
          }
        } else {
          if (str === "y" || str === "Y" || key.name === "return" || key.name === "enter") {
            startClean(confirmTargets, false);
          } else if (str === "n" || str === "N") {
            confirmTargets = [];
            confirmFromCursor = false;
            screen = "list";
            requestRender();
          }
        }
        return;
      }
      if (str === "q") {
        exitTui();
        return;
      }
      if (str === "?") {
        screen = "help";
        requestRender();
        return;
      }
      if (key.name === "escape") {
        if (state.visualAnchor !== null) {
          state.visualAnchor = null;
          state.statusLine = "Cancelled range selection";
          requestRender();
        } else if (state.searchQuery) {
          state.searchQuery = "";
          refreshVisible();
          requestRender();
        }
        return;
      }
      if (key.shift && key.name === "up" || str === "K") {
        stepSelect(state, -1);
        requestRender();
        return;
      }
      if (key.shift && key.name === "down" || str === "J") {
        stepSelect(state, 1);
        requestRender();
        return;
      }
      if (key.name === "up" || str === "k") {
        if (state.visibleRecords.length > 0) {
          state.cursor = Math.max(0, state.cursor - 1);
          requestRender();
        }
        return;
      }
      if (key.name === "down" || str === "j") {
        if (state.visibleRecords.length > 0) {
          state.cursor = Math.min(state.visibleRecords.length - 1, state.cursor + 1);
          requestRender();
        }
        return;
      }
      if (key.name === "pageup") {
        state.cursor = Math.max(0, state.cursor - 10);
        requestRender();
        return;
      }
      if (key.name === "pagedown") {
        state.cursor = Math.min(Math.max(0, state.visibleRecords.length - 1), state.cursor + 10);
        requestRender();
        return;
      }
      if (key.name === "home" || str === "g") {
        state.cursor = 0;
        requestRender();
        return;
      }
      if (key.name === "end" || str === "G") {
        state.cursor = Math.max(0, state.visibleRecords.length - 1);
        requestRender();
        return;
      }
      if (str === "v") {
        if (state.visibleRecords.length > 0) {
          if (state.visualAnchor === null) {
            state.visualAnchor = state.cursor;
            state.statusLine = "Range select: move cursor, then Space/v to select or d/Enter to clean";
          } else {
            const res = commitVisualRange(state);
            state.statusLine = `${res.selected ? "Selected" : "Deselected"} ${res.count} worktree(s) in range`;
          }
          requestRender();
        }
        return;
      }
      if (str === " ") {
        if (state.visualAnchor !== null) {
          const res = commitVisualRange(state);
          state.statusLine = `${res.selected ? "Selected" : "Deselected"} ${res.count} worktree(s) in range`;
          requestRender();
          return;
        }
        const current = state.visibleRecords[state.cursor];
        if (current) {
          if (state.selectedIds.has(current.id))
            state.selectedIds.delete(current.id);
          else
            state.selectedIds.add(current.id);
          if (state.cursor < state.visibleRecords.length - 1)
            state.cursor++;
          requestRender();
        }
        return;
      }
      if (key.ctrl && key.name === "a" || str === "V") {
        const res = toggleAllVisible(state);
        state.statusLine = res.count === 0 ? "No visible worktrees" : `${res.selected ? "Selected" : "Deselected"} ${res.count} visible worktree(s)`;
        requestRender();
        return;
      }
      if (str === "a") {
        const added = selectSafeVisible(state);
        state.statusLine = added > 0 ? `Selected ${added} safe worktree(s)` : "No additional safe worktrees in current view";
        requestRender();
        return;
      }
      if (str === "i") {
        const count = invertVisibleSelection(state);
        state.statusLine = `Inverted selection in view (${count} selected)`;
        requestRender();
        return;
      }
      if (str === "m") {
        const res = toggleRepoVisible(state);
        if (res) {
          state.statusLine = `${res.selected ? "Selected" : "Deselected"} ${res.count} item(s) in ${res.repoName}`;
          requestRender();
        }
        return;
      }
      if (str === "A") {
        state.selectedIds.clear();
        state.visualAnchor = null;
        state.statusLine = "Cleared selection";
        requestRender();
        return;
      }
      if (str === "f") {
        const nextIdx = (FILTER_ORDER.indexOf(state.filterMode) + 1) % FILTER_ORDER.length;
        state.filterMode = FILTER_ORDER[nextIdx];
        state.visualAnchor = null;
        refreshVisible();
        requestRender();
        return;
      }
      if (str === "s") {
        const nextIdx = (SORT_ORDER.indexOf(state.sortField) + 1) % SORT_ORDER.length;
        state.sortField = SORT_ORDER[nextIdx];
        state.visualAnchor = null;
        refreshVisible();
        requestRender();
        return;
      }
      if (str === "/") {
        searchQueryBeforeEdit = state.searchQuery;
        searchDraft = state.searchQuery;
        screen = "search";
        requestRender();
        return;
      }
      if (str === "t") {
        trashMode = !trashMode;
        requestRender();
        return;
      }
      if (str === "b") {
        deleteBranches = !deleteBranches;
        requestRender();
        return;
      }
      if (str === "c") {
        activeTheme = activeTheme === "dark" ? "light" : "dark";
        UI = getTuiPalette(activeTheme);
        state.statusLine = `Theme: ${activeTheme}`;
        requestRender();
        return;
      }
      if (str === "r") {
        startScan();
        return;
      }
      if (key.name === "return" || key.name === "enter" || str === "d" || key.name === "delete" || key.name === "backspace") {
        enterConfirm();
        requestRender();
      }
    };
    process.stdout.write("\x1B[?1049h\x1B[?25l");
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("keypress", onKeypress);
    process.stdout.on("resize", requestRender);
    process.once("SIGINT", exitTui);
    process.once("SIGTERM", exitTui);
    startScan();
  });
}
function isWideCodePoint(cp) {
  return cp >= 4352 && cp <= 4447 || cp === 9001 || cp === 9002 || cp >= 11904 && cp <= 12350 || cp >= 12352 && cp <= 42191 || cp >= 44032 && cp <= 55203 || cp >= 63744 && cp <= 64255 || cp >= 65040 && cp <= 65049 || cp >= 65072 && cp <= 65135 || cp >= 65280 && cp <= 65376 || cp >= 65504 && cp <= 65510 || cp >= 127744 && cp <= 129782 || cp >= 131072 && cp <= 262141;
}
function fitAnsiLine(str, maxCols, bgSeq) {
  if (maxCols <= 0)
    return "";
  let visible = 0;
  let i = 0;
  let result = bgSeq ?? "";
  while (i < str.length) {
    if (str.charCodeAt(i) === 27 && str[i + 1] === "[") {
      const end = str.indexOf("m", i);
      if (end !== -1) {
        const code = str.slice(i, end + 1);
        result += code;
        if (bgSeq && code === "\x1B[0m") {
          result += bgSeq;
        }
        i = end + 1;
        continue;
      }
    }
    const cp = str.codePointAt(i);
    const charLen = cp > 65535 ? 2 : 1;
    const width = isWideCodePoint(cp) ? 2 : 1;
    if (visible + width > maxCols) {
      break;
    }
    result += str.slice(i, i + charLen);
    visible += width;
    i += charLen;
  }
  if (bgSeq && visible < maxCols) {
    result += " ".repeat(maxCols - visible);
  }
  return `${result}\x1B[0m`;
}
function flushFrame(lines, rows, _cols) {
  const padded = lines.slice(0, rows);
  while (padded.length < rows) {
    padded.push("");
  }
  const body = padded.map((line) => `${line}\x1B[K`).join(`\r
`);
  process.stdout.write(`\x1B[H${body}`);
}

// src/cli.ts
var VERSION = "1.1.0";
var VALID_FILTERS = new Set([
  "all",
  "safe",
  "caution",
  "danger",
  "dirty",
  "prunable",
  "orphan"
]);
var VALID_SORTS = new Set(["safety", "size", "age", "repo", "path"]);
function parseCliArgs(argv) {
  const parsed = {
    command: "tui",
    positionals: [],
    roots: [],
    excludes: [],
    noSize: false,
    json: false,
    force: false,
    dryRun: false,
    yes: false,
    onlySafe: false,
    filter: "all",
    sort: "safety",
    pauseMs: 50
  };
  let commandSet = false;
  const takeValue = (idx, flag) => {
    const val = argv[idx + 1];
    if (val === undefined || val.startsWith("-")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return [val, idx + 1];
  };
  for (let i = 0;i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      parsed.command = "help";
      return parsed;
    }
    if (arg === "-v" || arg === "--version") {
      parsed.command = "version";
      return parsed;
    }
    if (!commandSet && !arg.startsWith("-")) {
      if (arg === "scan" || arg === "clean" || arg === "config" || arg === "tui") {
        parsed.command = arg;
        commandSet = true;
        continue;
      }
      if (arg === "help") {
        parsed.command = "help";
        return parsed;
      }
    }
    if (arg === "--root" || arg === "-r") {
      const [val, next] = takeValue(i, arg);
      parsed.roots.push(val);
      i = next;
    } else if (arg === "--exclude" || arg === "-x") {
      const [val, next] = takeValue(i, arg);
      parsed.excludes.push(val);
      i = next;
    } else if (arg === "--max-depth") {
      const [val, next] = takeValue(i, arg);
      const n = Number(val);
      if (!Number.isFinite(n) || n < 1)
        throw new Error(`Invalid --max-depth: ${val}`);
      parsed.maxDepth = Math.trunc(n);
      i = next;
    } else if (arg === "--no-size") {
      parsed.noSize = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--trash") {
      parsed.trash = true;
    } else if (arg === "--delete-branches") {
      parsed.deleteBranches = true;
    } else if (arg === "--force" || arg === "-f") {
      parsed.force = true;
    } else if (arg === "--dry-run" || arg === "-n") {
      parsed.dryRun = true;
    } else if (arg === "--yes" || arg === "-y") {
      parsed.yes = true;
    } else if (arg === "--only-safe") {
      parsed.onlySafe = true;
    } else if (arg === "--older-than") {
      const [val, next] = takeValue(i, arg);
      parsed.olderThan = val;
      i = next;
    } else if (arg === "--filter") {
      const [val, next] = takeValue(i, arg);
      if (!VALID_FILTERS.has(val)) {
        throw new Error(`Invalid --filter "${val}". Expected: ${Array.from(VALID_FILTERS).join(", ")}`);
      }
      parsed.filter = val;
      i = next;
    } else if (arg === "--sort") {
      const [val, next] = takeValue(i, arg);
      if (!VALID_SORTS.has(val)) {
        throw new Error(`Invalid --sort "${val}". Expected: ${Array.from(VALID_SORTS).join(", ")}`);
      }
      parsed.sort = val;
      i = next;
    } else if (arg === "--match" || arg === "-m") {
      const [val, next] = takeValue(i, arg);
      parsed.match = val;
      i = next;
    } else if (arg === "--theme") {
      const [val, next] = takeValue(i, arg);
      if (val !== "auto" && val !== "dark" && val !== "light") {
        throw new Error(`Invalid --theme "${val}". Expected: auto, dark, light`);
      }
      parsed.theme = val;
      i = next;
    } else if (arg === "--pause-ms") {
      const [val, next] = takeValue(i, arg);
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0)
        throw new Error(`Invalid --pause-ms: ${val}`);
      parsed.pauseMs = Math.trunc(n);
      i = next;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}
function printHelp() {
  console.log(`wtsweep v${VERSION} — Scan, inspect, and safely clean hidden git worktrees

Usage:
  wtsweep [tui] [options]          Launch interactive TUI (default in TTY)
  wtsweep scan [options]           Scan and print discovered worktrees
  wtsweep clean [options]          Clean matching worktrees non-interactively
  wtsweep config <action>          Manage ~/.config/wtsweep/config.json

Options:
  -r, --root <dir>                 Scan root directory (repeatable; overrides defaults)
  -x, --exclude <name-or-path>     Extra directory name or path prefix to skip (repeatable)
      --max-depth <n>              Max directory traversal depth (default: 12)
      --no-size                    Skip disk usage estimation for faster scans
      --filter <mode>              all | safe | caution | danger | dirty | prunable | orphan
      --sort <field>               safety | size | age | repo | path
      --theme <mode>               auto | dark | light (default: auto)
  -m, --match <text>               Case-insensitive substring match on path/repo/branch
      --older-than <duration>      Only include items older than e.g. 12h, 7d, 2w
      --only-safe                  Alias for --filter safe
      --trash                      Move removed directories to OS Trash (O(1) on same disk)
      --delete-branches            Delete merged local branches after cleanup (git branch -d)
  -f, --force                      Allow deleting dirty or locked worktrees
  -n, --dry-run                    Preview cleanup without modifying disk
  -y, --yes                        Confirm non-interactive deletion
      --pause-ms <ms>              Yield pause between deletions (default: 50)
      --json                       Output JSON

Config subcommands:
  wtsweep config path
  wtsweep config show
  wtsweep config add-root <dir>
  wtsweep config rm-root <dir>
  wtsweep config add-exclude <name-or-path>
  wtsweep config rm-exclude <name-or-path>
  wtsweep config set <theme|defaultTrash|defaultDeleteBranches|scanConcurrency|sizeConcurrency|maxDepth> <val>`);
}
async function runScan(args) {
  const config = loadConfig();
  const roots = resolveEffectiveRoots(args.roots, config);
  const excludes = [...config.excludes, ...args.excludes];
  const maxDepth = args.maxDepth ?? config.maxDepth;
  const discovered = await discoverWorktrees({
    roots,
    excludes,
    maxDepth,
    concurrency: config.scanConcurrency
  });
  const inspected = await inspectWorktrees(discovered, {
    concurrency: config.scanConcurrency
  });
  if (!args.noSize) {
    await computeSizesInBackground(inspected, {
      concurrency: config.sizeConcurrency
    });
  }
  let olderThanMs = null;
  if (args.olderThan) {
    olderThanMs = parseDurationMs(args.olderThan);
    if (olderThanMs === null) {
      throw new Error(`Invalid duration "${args.olderThan}". Example: 12h, 7d, 2w`);
    }
  }
  const mode = args.onlySafe ? "safe" : args.filter;
  const filtered = filterRecords(inspected, {
    mode,
    query: args.match,
    olderThanMs
  });
  return sortRecords(filtered, args.sort);
}
async function handleConfigCommand(positionals) {
  const action = positionals[0] ?? "show";
  const configPath = getConfigPath();
  const config = loadConfig(configPath);
  switch (action) {
    case "path":
      console.log(configPath);
      return;
    case "show":
      console.log(JSON.stringify(config, null, 2));
      return;
    case "add-root": {
      const target = positionals[1];
      if (!target)
        throw new Error("Usage: wtsweep config add-root <dir>");
      const abs = path6.resolve(expandHome(target));
      if (!config.roots.includes(abs))
        config.roots.push(abs);
      saveConfig(config, configPath);
      console.log(`Added root: ${abs}`);
      return;
    }
    case "rm-root": {
      const target = positionals[1];
      if (!target)
        throw new Error("Usage: wtsweep config rm-root <dir>");
      const abs = path6.resolve(expandHome(target));
      config.roots = config.roots.filter((r) => r !== abs && r !== target);
      saveConfig(config, configPath);
      console.log(`Removed root: ${abs}`);
      return;
    }
    case "add-exclude": {
      const target = positionals[1];
      if (!target)
        throw new Error("Usage: wtsweep config add-exclude <name-or-path>");
      if (!config.excludes.includes(target))
        config.excludes.push(target);
      saveConfig(config, configPath);
      console.log(`Added exclude: ${target}`);
      return;
    }
    case "rm-exclude": {
      const target = positionals[1];
      if (!target)
        throw new Error("Usage: wtsweep config rm-exclude <name-or-path>");
      config.excludes = config.excludes.filter((e) => e !== target);
      saveConfig(config, configPath);
      console.log(`Removed exclude: ${target}`);
      return;
    }
    case "set": {
      const key = positionals[1];
      const val = positionals[2];
      if (!key || val === undefined) {
        throw new Error("Usage: wtsweep config set <key> <value>");
      }
      if (key === "theme") {
        if (val !== "auto" && val !== "dark" && val !== "light") {
          throw new Error(`Expected auto|dark|light for ${key}`);
        }
        config.theme = val;
      } else if (key === "defaultTrash" || key === "defaultDeleteBranches") {
        if (val !== "true" && val !== "false") {
          throw new Error(`Expected true|false for ${key}`);
        }
        config[key] = val === "true";
      } else if (key === "scanConcurrency" || key === "sizeConcurrency" || key === "deleteConcurrency" || key === "maxDepth") {
        const n = Number(val);
        if (!Number.isFinite(n) || n < 1)
          throw new Error(`Expected positive integer for ${key}`);
        config[key] = Math.trunc(n);
      } else {
        throw new Error(`Unknown config key: ${key}`);
      }
      saveConfig(config, configPath);
      console.log(`Updated ${key} = ${val}`);
      return;
    }
    default:
      throw new Error(`Unknown config action: ${action}`);
  }
}
async function main(argv) {
  try {
    const args = parseCliArgs(argv);
    if (args.command === "help") {
      printHelp();
      return;
    }
    if (args.command === "version") {
      console.log(VERSION);
      return;
    }
    if (args.command === "config") {
      await handleConfigCommand(args.positionals);
      return;
    }
    const config = loadConfig();
    if (args.command === "tui" && process.stdin.isTTY && process.stdout.isTTY && !args.json) {
      const roots = resolveEffectiveRoots(args.roots, config);
      const excludes = [...config.excludes, ...args.excludes];
      if (args.maxDepth !== undefined) {
        config.maxDepth = args.maxDepth;
      }
      await runTui({
        roots,
        excludes,
        config,
        initialTrash: args.trash ?? config.defaultTrash,
        initialDeleteBranches: args.deleteBranches ?? config.defaultDeleteBranches,
        computeSize: !args.noSize,
        theme: args.theme ?? config.theme
      });
      return;
    }
    if (args.command === "scan" || args.command === "tui" && (!process.stdout.isTTY || args.json)) {
      const records = await runScan(args);
      if (args.json) {
        console.log(JSON.stringify(records, null, 2));
      } else {
        const themeHint = args.theme === "dark" || args.theme === "light" ? args.theme : config.theme === "dark" || config.theme === "light" ? config.theme : undefined;
        console.log(formatTable(records, themeHint));
      }
      return;
    }
    if (args.command === "clean") {
      const targets = await runScan(args);
      if (targets.length === 0) {
        if (args.json) {
          console.log(JSON.stringify({ removedCount: 0, skippedCount: 0, failedCount: 0, freedBytes: 0, results: [] }, null, 2));
        } else {
          console.log("No matching worktrees to clean.");
        }
        return;
      }
      if (!args.dryRun && !args.yes) {
        console.log(formatTable(targets));
        console.error("\nRefusing to delete without --yes (or pass --dry-run to preview, or run `wtsweep` without arguments for interactive TUI).");
        process.exitCode = 2;
        return;
      }
      const summary = await cleanWorktrees(targets, {
        trash: args.trash ?? config.defaultTrash,
        deleteBranches: args.deleteBranches ?? config.defaultDeleteBranches,
        force: args.force,
        dryRun: args.dryRun,
        concurrency: config.deleteConcurrency,
        pauseBetweenMs: args.pauseMs,
        onProgress: args.json ? undefined : (ev) => {
          if (ev.type === "finish") {
            const r = ev.result;
            const extra = r.message ? ` (${r.message})` : "";
            const br = r.branchDeleted ? ` [deleted branch ${r.branchDeleted}]` : "";
            console.log(`[${ev.index}/${ev.total}] ${r.status.toUpperCase()} ${shortenHome(r.record.path)} via ${r.method}${br}${extra}`);
          }
        }
      });
      if (args.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(`
Summary: ${args.dryRun ? "would remove" : "removed"} ${summary.removedCount}, skipped ${summary.skippedCount}, failed ${summary.failedCount}, space ${formatBytes(summary.freedBytes)}`);
      }
      if (summary.failedCount > 0) {
        process.exitCode = 1;
      }
    }
  } catch (err) {
    console.error(`wtsweep error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
var isDirectExecution = typeof Bun !== "undefined" ? __require.main == __require.module : process.argv[1]?.endsWith("cli.ts") || process.argv[1]?.endsWith("cli.js");
if (isDirectExecution) {
  await main(process.argv.slice(2));
}
export {
  main
};
