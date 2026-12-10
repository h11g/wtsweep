import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_EXCLUDE_DIR_NAMES } from "./config.js";
import { yieldToEventLoop } from "./exec.js";
import type { DiscoveredRepo, RawDiscoveredWorktree, ScanProgressEvent } from "./types.js";

export interface DiscoveryOptions {
  roots: string[];
  excludes: string[];
  maxDepth: number;
  concurrency: number;
  progressTarget?: "worktrees" | "repos";
  signal?: AbortSignal;
  onProgress?: (event: ScanProgressEvent) => void;
}

export interface WorkspaceDiscoveryResult {
  worktrees: RawDiscoveredWorktree[];
  repos: DiscoveredRepo[];
}

interface PendingDir {
  dir: string;
  depth: number;
}

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function parseGitdirFileContent(content: string): string | null {
  const firstLine = content.split(/\r?\n/, 1)[0]?.trim();
  if (!firstLine) return null;
  const match = /^gitdir:\s*(.+)$/i.exec(firstLine);
  return match ? match[1].trim() : null;
}

/**
 * Distinguishes worktree `.git` files from submodule `.git` files.
 * Worktree gitdirs always live under `.../worktrees/<name>`, whereas submodules
 * live under `.../modules/...`.
 */
export function isWorktreeGitdirPath(gitdirPath: string): boolean {
  const normalized = gitdirPath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.includes("/.git/modules/") || normalized.includes("/modules/")) {
    return false;
  }
  const parts = normalized.split("/");
  return parts.length >= 2 && parts[parts.length - 2] === "worktrees";
}

function deriveMainRepoFromGitdir(gitdir: string): string | null {
  const commondirFile = path.join(gitdir, "commondir");
  if (existsSync(commondirFile)) {
    try {
      const rel = readFileSync(commondirFile, "utf8").trim();
      const commonDir = path.resolve(gitdir, rel);
      if (path.basename(commonDir) === ".git") {
        return path.dirname(commonDir);
      }
      // Bare repository case: commondir points to the bare repo itself
      return commonDir;
    } catch {
      // fall through to path parsing
    }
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

function stripTrailingGitSuffix(gitFilePath: string): string {
  const normalized = gitFilePath.replace(/[/\\]+$/, "");
  if (path.basename(normalized) === ".git") {
    return path.dirname(normalized);
  }
  return normalized;
}

function isExcluded(
  dirPath: string,
  dirName: string,
  excludeNames: Set<string>,
  excludePaths: string[],
): boolean {
  if (excludeNames.has(dirName)) return true;
  const normalized = path.resolve(dirPath);
  for (const prefix of excludePaths) {
    if (normalized === prefix || normalized.startsWith(prefix + path.sep)) {
      return true;
    }
  }
  return false;
}

/**
 * Discovers worktrees and git repositories bidirectionally:
 * 1) Forward traversal across `roots` looking for linked `.git` files and main `.git` directories (plus bare repos).
 * 2) Reverse lookup from every discovered repo's `.git/worktrees/*` metadata so worktrees
 *    living outside `roots` (or deleted/prunable ones) are always surfaced.
 */
export async function discoverWorkspace(
  options: DiscoveryOptions,
): Promise<WorkspaceDiscoveryResult> {
  const excludeNames = new Set<string>(DEFAULT_EXCLUDE_DIR_NAMES);
  const excludePaths: string[] = [];

  for (const entry of options.excludes) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.includes("/") || trimmed.includes("\\")) {
      excludePaths.push(path.resolve(trimmed));
    } else {
      excludeNames.add(trimmed);
    }
  }

  const discovered = new Map<string, RawDiscoveredWorktree>();
  const repos = new Map<string, DiscoveredRepo>();
  const visitedRealDirs = new Set<string>();
  const inspectedMainGitDirs = new Set<string>();

  const addRepo = (repoPath: string, gitDir: string, bare: boolean) => {
    const realRepoPath = safeRealpath(repoPath);
    const realGitDir = safeRealpath(gitDir);
    if (!repos.has(realGitDir)) {
      repos.set(realGitDir, {
        path: realRepoPath,
        gitDir: realGitDir,
        name: path.basename(realRepoPath) || realRepoPath,
        bare,
      });
    }
  };

  const addRecord = (record: RawDiscoveredWorktree) => {
    const existing = discovered.get(record.id);
    if (!existing) {
      discovered.set(record.id, record);
      return;
    }
    // Prefer linked metadata with richer mainRepo/gitdir info
    if (existing.kind === "orphan" && record.kind === "linked") {
      discovered.set(record.id, record);
    }
  };

  const inspectRepoWorktreesDir = async (gitDir: string, mainRepoPath: string) => {
    const realGitDir = safeRealpath(gitDir);
    if (inspectedMainGitDirs.has(realGitDir)) return;
    inspectedMainGitDirs.add(realGitDir);

    const worktreesMetaDir = path.join(realGitDir, "worktrees");
    if (!existsSync(worktreesMetaDir)) return;

    let entries: string[];
    try {
      entries = await readdir(worktreesMetaDir);
    } catch {
      return;
    }

    for (const wtName of entries) {
      if (options.signal?.aborted) return;
      const metaDir = path.join(worktreesMetaDir, wtName);
      try {
        const metaStat = await lstat(metaDir);
        if (!metaStat.isDirectory()) continue;
      } catch {
        continue;
      }

      const gitdirPtrFile = path.join(metaDir, "gitdir");
      if (!existsSync(gitdirPtrFile)) continue;

      let targetGitFileRaw = "";
      try {
        targetGitFileRaw = (await readFile(gitdirPtrFile, "utf8")).trim();
      } catch {
        continue;
      }
      if (!targetGitFileRaw) continue;

      const resolvedGitFile = path.isAbsolute(targetGitFileRaw)
        ? path.resolve(targetGitFileRaw)
        : path.resolve(metaDir, targetGitFileRaw);
      const wtPath = stripTrailingGitSuffix(resolvedGitFile);
      const canonicalWtPath = existsSync(wtPath) ? safeRealpath(wtPath) : wtPath;

      const lockedFile = path.join(metaDir, "locked");
      let locked = false;
      let lockReason: string | null = null;
      if (existsSync(lockedFile)) {
        locked = true;
        try {
          lockReason = (await readFile(lockedFile, "utf8")).trim() || null;
        } catch {
          lockReason = null;
        }
      }

      const wtExists = existsSync(wtPath) && existsSync(resolvedGitFile);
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
          prunableReason: null,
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
          prunableReason: "worktree directory missing",
        });
      }
    }
  };

  const inspectDotGitFile = async (wtDir: string, dotGitPath: string) => {
    let content = "";
    try {
      content = await readFile(dotGitPath, "utf8");
    } catch {
      return;
    }

    const rawGitdir = parseGitdirFileContent(content);
    if (!rawGitdir) return;

    const resolvedGitdir = path.isAbsolute(rawGitdir)
      ? path.resolve(rawGitdir)
      : path.resolve(wtDir, rawGitdir);

    if (!isWorktreeGitdirPath(resolvedGitdir)) {
      return;
    }

    const canonicalWtPath = safeRealpath(wtDir);
    const worktreeName = path.basename(resolvedGitdir);
    const mainRepoPath = deriveMainRepoFromGitdir(resolvedGitdir);
    const gitdirExists = existsSync(resolvedGitdir);

    if (gitdirExists && mainRepoPath && existsSync(mainRepoPath)) {
      const hasDotGitDir = existsSync(path.join(mainRepoPath, ".git"));
      const mainGitDir = hasDotGitDir
        ? path.join(mainRepoPath, ".git")
        : mainRepoPath;
      addRepo(mainRepoPath, mainGitDir, !hasDotGitDir);
      await inspectRepoWorktreesDir(mainGitDir, mainRepoPath);

      if (!discovered.has(`path:${canonicalWtPath}`)) {
        const lockedFile = path.join(resolvedGitdir, "locked");
        let locked = false;
        let lockReason: string | null = null;
        if (existsSync(lockedFile)) {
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
          prunableReason: null,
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
        prunableReason: null,
      });
    }
  };

  const queue: PendingDir[] = [];
  for (const root of options.roots) {
    const resolved = path.resolve(root);
    if (!existsSync(resolved)) continue;
    try {
      const stat = lstatSync(resolved);
      if (!stat.isDirectory()) continue;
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

  await new Promise<void>((resolveAll) => {
    const concurrency = Math.max(1, options.concurrency);

    const scheduleNext = () => {
      if (options.signal?.aborted) {
        if (activeWorkers === 0) resolveAll();
        return;
      }
      while (activeWorkers < concurrency && queue.length > 0) {
        const next = queue.pop()!;
        activeWorkers++;
        void processDir(next).finally(() => {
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

    const processDir = async ({ dir, depth }: PendingDir) => {
      if (options.signal?.aborted) return;
      dirsScanned++;
      if (dirsScanned % 40 === 0) {
        options.onProgress?.({
          phase: "discovering",
          dirsScanned,
          foundCount: options.progressTarget === "repos" ? repos.size : discovered.size,
          currentDir: dir,
        });
        // Brief yield so directory scanning stays gentle on the event loop & CPU
        await yieldToEventLoop(0);
      }

      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      let hasDotGit = false;
      let isLinkedWorktreeDir = false;
      let looksLikeBareRepo = false;
      let hasHead = false;
      let hasObjects = false;
      let hasRefs = false;
      let hasWorktreesDir = false;

      for (const entry of entries) {
        if (entry.name === ".git") {
          hasDotGit = true;
          const dotGitPath = path.join(dir, ".git");
          if (entry.isFile()) {
            isLinkedWorktreeDir = true;
            await inspectDotGitFile(dir, dotGitPath);
          } else if (entry.isDirectory()) {
            addRepo(dir, dotGitPath, false);
            await inspectRepoWorktreesDir(dotGitPath, dir);
          } else if (entry.isSymbolicLink()) {
            try {
              const st = lstatSync(safeRealpath(dotGitPath));
              if (st.isFile()) {
                isLinkedWorktreeDir = true;
                await inspectDotGitFile(dir, dotGitPath);
              } else if (st.isDirectory()) {
                addRepo(dir, dotGitPath, false);
                await inspectRepoWorktreesDir(dotGitPath, dir);
              }
            } catch {
              // ignore broken symlink
            }
          }
        } else if (entry.name === "HEAD" && entry.isFile()) {
          hasHead = true;
        } else if (entry.name === "objects" && entry.isDirectory()) {
          hasObjects = true;
        } else if (entry.name === "refs" && entry.isDirectory()) {
          hasRefs = true;
        } else if (entry.name === "worktrees" && entry.isDirectory()) {
          hasWorktreesDir = true;
        }
      }

      looksLikeBareRepo = !hasDotGit && hasHead && hasObjects && (hasRefs || hasWorktreesDir);
      if (looksLikeBareRepo) {
        addRepo(dir, dir, true);
        if (hasWorktreesDir) {
          await inspectRepoWorktreesDir(dir, dir);
        }
      }

      if (depth >= options.maxDepth || looksLikeBareRepo) {
        return;
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name === ".git") continue;
        // Inside a linked worktree checkout, skip normal project subdirectories (src/, etc.)
        // and only inspect hidden agent directories (e.g. .claude) to keep disk I/O low.
        if (isLinkedWorktreeDir && !entry.name.startsWith(".")) continue;
        const childPath = path.join(dir, entry.name);
        if (isExcluded(childPath, entry.name, excludeNames, excludePaths)) {
          continue;
        }
        const realChild = safeRealpath(childPath);
        if (visitedRealDirs.has(realChild)) continue;
        visitedRealDirs.add(realChild);
        queue.push({ dir: realChild, depth: depth + 1 });
      }
    };

    scheduleNext();
  });

  options.onProgress?.({
    phase: "discovering",
    dirsScanned,
    foundCount: options.progressTarget === "repos" ? repos.size : discovered.size,
    currentDir: "",
  });

  return {
    worktrees: Array.from(discovered.values()).sort((a, b) => a.path.localeCompare(b.path)),
    repos: Array.from(repos.values()).sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export async function discoverWorktrees(
  options: DiscoveryOptions,
): Promise<RawDiscoveredWorktree[]> {
  return (await discoverWorkspace(options)).worktrees;
}

export async function discoverRepositories(
  options: DiscoveryOptions,
): Promise<DiscoveredRepo[]> {
  return (await discoverWorkspace({ ...options, progressTarget: "repos" })).repos;
}
