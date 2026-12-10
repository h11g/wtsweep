import { existsSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execCommand, mapWithConcurrency, yieldToEventLoop } from "./exec.js";
import { classifySafety } from "./safety.js";
import type {
  RawDiscoveredWorktree,
  ScanProgressEvent,
  WorktreeRecord,
} from "./types.js";

const KNOWN_SOURCE_SEGMENTS: Array<[RegExp, string]> = [
  [/^\.claude$/i, "claude"],
  [/^\.codex$/i, "codex"],
  [/^\.paseo$/i, "paseo"],
  [/^\.cursor$/i, "cursor"],
  [/^\.gemini$/i, "gemini"],
  [/^\.windsurf$/i, "windsurf"],
  [/^\.aider$/i, "aider"],
  [/^\.super\.engineering$/i, "super.eng"],
  [/^\.worktrees?$/i, "worktrees"],
];

export function detectSourceHint(wtPath: string): string | null {
  const normalized = wtPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);

  for (const seg of segments) {
    for (const [pattern, label] of KNOWN_SOURCE_SEGMENTS) {
      if (pattern.test(seg)) return label;
    }
  }

  const tmpDir = os.tmpdir().replace(/\\/g, "/").replace(/\/+$/, "");
  if (
    normalized.startsWith("/tmp/") ||
    normalized.startsWith("/private/tmp/") ||
    (tmpDir && normalized.startsWith(`${tmpDir}/`))
  ) {
    return "tmp";
  }

  // Generic fallback: if located inside any dot-directory under $HOME
  const home = os.homedir().replace(/\\/g, "/").replace(/\/+$/, "");
  if (home && normalized.startsWith(`${home}/.`)) {
    const rest = normalized.slice(home.length + 1);
    const firstSeg = rest.split("/", 1)[0];
    if (firstSeg && firstSeg.startsWith(".")) {
      return firstSeg.slice(1);
    }
  }

  return null;
}

async function safeMtimeMs(targetPath: string): Promise<number | null> {
  try {
    const st = await lstat(targetPath);
    return st.mtimeMs;
  } catch {
    return null;
  }
}

async function readHeadMetadata(gitdir: string | null): Promise<{
  branch: string | null;
  headSha: string | null;
  detached: boolean;
}> {
  if (!gitdir) return { branch: null, headSha: null, detached: false };
  try {
    const raw = (await readFile(path.join(gitdir, "HEAD"), "utf8")).trim();
    if (raw.startsWith("ref:")) {
      const ref = raw.slice(4).trim();
      const branch = ref.startsWith("refs/heads/")
        ? ref.slice("refs/heads/".length)
        : ref;
      return { branch, headSha: null, detached: false };
    }
    if (/^[0-9a-f]{7,40}$/i.test(raw)) {
      return { branch: null, headSha: raw.slice(0, 7), detached: true };
    }
  } catch {
    // ignore
  }
  return { branch: null, headSha: null, detached: false };
}

export async function resolveDefaultBaseRef(
  mainRepoPath: string,
  cache: Map<string, string | null>,
  signal?: AbortSignal,
): Promise<string | null> {
  if (cache.has(mainRepoPath)) {
    return cache.get(mainRepoPath) ?? null;
  }

  const candidates = [
    "refs/remotes/origin/HEAD",
    "refs/heads/main",
    "refs/heads/master",
    "refs/remotes/origin/main",
    "refs/remotes/origin/master",
  ];

  let resolved: string | null = null;

  // Try symbolic-ref for origin/HEAD first
  const originHead = await execCommand(
    "git",
    ["-C", mainRepoPath, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    { signal, timeoutMs: 5_000 },
  );
  if (originHead.exitCode === 0 && originHead.stdout.trim()) {
    resolved = originHead.stdout.trim();
  }

  if (!resolved) {
    for (const ref of candidates.slice(1)) {
      const check = await execCommand(
        "git",
        ["-C", mainRepoPath, "rev-parse", "--verify", "--quiet", ref],
        { signal, timeoutMs: 5_000 },
      );
      if (check.exitCode === 0) {
        resolved = ref.replace(/^refs\/(heads|remotes)\//, "");
        break;
      }
    }
  }

  if (!resolved) {
    const headCheck = await execCommand(
      "git",
      ["-C", mainRepoPath, "rev-parse", "--verify", "--quiet", "HEAD"],
      { signal, timeoutMs: 5_000 },
    );
    if (headCheck.exitCode === 0) {
      resolved = "HEAD";
    }
  }

  cache.set(mainRepoPath, resolved);
  return resolved;
}

export async function inspectWorktrees(
  discovered: readonly RawDiscoveredWorktree[],
  options: {
    concurrency: number;
    signal?: AbortSignal;
    onProgress?: (event: ScanProgressEvent) => void;
  },
): Promise<WorktreeRecord[]> {
  const baseRefCache = new Map<string, string | null>();
  let completed = 0;

  return mapWithConcurrency(
    discovered,
    options.concurrency,
    async (raw) => {
      const record = await inspectSingleWorktree(raw, baseRefCache, options.signal);
      completed++;
      options.onProgress?.({
        phase: "inspecting",
        completed,
        total: discovered.length,
        currentPath: raw.path,
      });
      return record;
    },
    options.signal,
  );
}

async function inspectSingleWorktree(
  raw: RawDiscoveredWorktree,
  baseRefCache: Map<string, string | null>,
  signal?: AbortSignal,
): Promise<WorktreeRecord> {
  const mainRepoName = raw.mainRepoPath
    ? path.basename(raw.mainRepoPath) || raw.mainRepoPath
    : "<unknown>";
  const sourceHint = detectSourceHint(raw.path);

  if (raw.kind === "prunable") {
    const headMeta = await readHeadMetadata(raw.gitdir);
    const lastActiveMs = raw.gitdir ? await safeMtimeMs(raw.gitdir) : null;
    let merged: boolean | null = null;
    let mergedInto: string | null = null;
    const targetRef = headMeta.branch ? `refs/heads/${headMeta.branch}` : headMeta.headSha;
    if (raw.mainRepoPath && existsSync(raw.mainRepoPath) && targetRef) {
      const baseRef = await resolveDefaultBaseRef(raw.mainRepoPath, baseRefCache, signal);
      if (baseRef) {
        mergedInto = baseRef;
        const ancestorRes = await execCommand(
          "git",
          ["-C", raw.mainRepoPath, "merge-base", "--is-ancestor", targetRef, baseRef],
          { signal, timeoutMs: 5_000 },
        );
        if (ancestorRes.exitCode === 0) merged = true;
        else if (ancestorRes.exitCode === 1) merged = false;
      }
    }
    const { safety, reasons } = classifySafety({
      kind: raw.kind,
      locked: raw.locked,
      dirty: false,
      modifiedCount: 0,
      untrackedCount: 0,
      merged,
      aheadCount: null,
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
      sourceHint,
    };
  }

  // Fallback timestamps
  const dirMtime = await safeMtimeMs(raw.path);
  const indexMtime = raw.gitdir ? await safeMtimeMs(path.join(raw.gitdir, "index")) : null;

  if (raw.kind === "orphan") {
    const headMeta = await readHeadMetadata(
      raw.gitdir && existsSync(raw.gitdir) ? raw.gitdir : null,
    );
    const { safety, reasons } = classifySafety({
      kind: "orphan",
      locked: false,
      dirty: false,
      modifiedCount: 0,
      untrackedCount: 0,
      merged: null,
      aheadCount: null,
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
      sourceHint,
    };
  }

  // Linked worktree: run git status + branch + last commit + merge check
  const [statusRes, branchRes, logRes] = await Promise.all([
    execCommand("git", ["-C", raw.path, "status", "--porcelain=v1"], {
      signal,
      timeoutMs: 12_000,
    }),
    execCommand("git", ["-C", raw.path, "symbolic-ref", "--short", "-q", "HEAD"], {
      signal,
      timeoutMs: 5_000,
    }),
    execCommand("git", ["-C", raw.path, "log", "-1", "--format=%H%x00%ct%x00%s"], {
      signal,
      timeoutMs: 5_000,
    }),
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

  let branch: string | null = null;
  let detached = false;
  if (branchRes.exitCode === 0 && branchRes.stdout.trim()) {
    branch = branchRes.stdout.trim();
  } else {
    detached = true;
  }

  let fullHeadSha: string | null = null;
  let headSha: string | null = null;
  let lastCommitTimeMs: number | null = null;
  let lastCommitSubject: string | null = null;

  if (logRes.exitCode === 0 && logRes.stdout.trim()) {
    const [sha, ct, subject] = logRes.stdout.trimEnd().split("\0");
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

  let merged: boolean | null = null;
  let mergedInto: string | null = null;
  let aheadCount: number | null = null;
  let behindCount: number | null = null;

  if (raw.mainRepoPath && fullHeadSha) {
    const baseRef = await resolveDefaultBaseRef(raw.mainRepoPath, baseRefCache, signal);
    if (baseRef) {
      mergedInto = baseRef;
      const ancestorRes = await execCommand(
        "git",
        ["-C", raw.mainRepoPath, "merge-base", "--is-ancestor", fullHeadSha, baseRef],
        { signal, timeoutMs: 5_000 },
      );
      if (ancestorRes.exitCode === 0) {
        merged = true;
      } else if (ancestorRes.exitCode === 1) {
        merged = false;
      }
    }

    // Check upstream ahead/behind if branch tracks a remote, else compare against baseRef
    let compareRef: string | null = null;
    if (branch) {
      const upstreamRes = await execCommand(
        "git",
        ["-C", raw.path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
        { signal, timeoutMs: 4_000 },
      );
      if (upstreamRes.exitCode === 0 && upstreamRes.stdout.trim()) {
        compareRef = upstreamRes.stdout.trim();
      }
    }
    if (!compareRef && baseRef) {
      compareRef = baseRef;
    }

    if (compareRef) {
      const revListRes = await execCommand(
        "git",
        ["-C", raw.path, "rev-list", "--left-right", "--count", `${compareRef}...HEAD`],
        { signal, timeoutMs: 5_000 },
      );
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

  const timestamps = [indexMtime, dirMtime, lastCommitTimeMs].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  const lastActiveMs = timestamps.length > 0 ? Math.max(...timestamps) : null;

  const { safety, reasons } = classifySafety({
    kind: raw.kind,
    locked: raw.locked,
    dirty,
    modifiedCount,
    untrackedCount,
    merged,
    aheadCount,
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
    sourceHint,
  };
}

export async function estimateDirectorySize(
  dirPath: string,
  signal?: AbortSignal,
): Promise<number | null> {
  if (signal?.aborted) return null;

  if (process.platform !== "win32") {
    const res = await execCommand("du", ["-sk", dirPath], {
      signal,
      timeoutMs: 25_000,
      lowPriority: true,
    });
    if (res.aborted) return null;
    if (res.exitCode === 0) {
      const firstToken = res.stdout.trim().split(/\s+/, 1)[0];
      const kib = Number(firstToken);
      if (Number.isFinite(kib) && kib >= 0) {
        return kib * 1024;
      }
    }
  }

  // Cross-platform gentle fallback walk
  let total = 0;
  const stack = [dirPath];
  let visited = 0;

  while (stack.length > 0) {
    if (signal?.aborted) return null;
    const current = stack.pop()!;
    visited++;
    if (visited % 150 === 0) {
      await yieldToEventLoop(0);
    }

    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else {
        try {
          const st = await lstat(fullPath);
          total += st.size;
        } catch {
          // ignore
        }
      }
    }
  }

  return total;
}

export async function computeSizesInBackground(
  records: WorktreeRecord[],
  options: {
    concurrency: number;
    signal?: AbortSignal;
    onUpdate?: (record: WorktreeRecord, completed: number, total: number) => void;
  },
): Promise<void> {
  const targets = records.filter((r) => r.kind !== "prunable" && r.sizeState === "pending");
  let completed = 0;

  await mapWithConcurrency(
    targets,
    options.concurrency,
    async (record) => {
      if (options.signal?.aborted) return;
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
    },
    options.signal,
  );
}
