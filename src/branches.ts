import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { execCommand, mapWithConcurrency, yieldToEventLoop } from "./exec.js";
import { shortenHome } from "./format.js";
import { detectSourceHint, resolveDefaultBaseRef } from "./inspector.js";
import type {
  BranchCleanItemResult,
  BranchCleanOptions,
  BranchCleanSummary,
  BranchKind,
  BranchRecord,
  DiscoveredRepo,
  SafetyTier,
  ScanProgressEvent,
} from "./types.js";

export type BranchFilterMode =
  | "all"
  | "safe"
  | "caution"
  | "danger"
  | "merged"
  | "gone"
  | "unmerged"
  | "checked-out";

export type BranchSortField = "safety" | "age" | "repo" | "name";

const GIT_ENGLISH_ENV: Record<string, string | undefined> = {
  LC_ALL: "",
  LC_MESSAGES: "C",
  LANGUAGE: "C",
};

const FOR_EACH_REF_FORMAT =
  "%(refname:short)%00%(objectname)%00%(committerdate:unix)%00%(subject)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)%00%(worktreepath)";
const FOR_EACH_REF_FORMAT_COMPAT =
  "%(refname:short)%00%(objectname)%00%(committerdate:unix)%00%(subject)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)";

function safeRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

export function parseUpstreamTrack(
  track: string,
  hasUpstream: boolean,
): { gone: boolean; ahead: number | null; behind: number | null } {
  if (!hasUpstream) {
    return { gone: false, ahead: null, behind: null };
  }
  if (/\bgone\b/i.test(track)) {
    return { gone: true, ahead: null, behind: null };
  }
  const aheadMatch = /\bahead\s+(\d+)\b/i.exec(track);
  const behindMatch = /\bbehind\s+(\d+)\b/i.exec(track);
  return {
    gone: false,
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
  };
}

export async function deriveDefaultBranchName(
  baseRef: string | null,
  repoPath: string,
  localBranchNames: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!baseRef) return null;

  if (baseRef === "HEAD") {
    const headSym = await execCommand(
      "git",
      ["-C", repoPath, "symbolic-ref", "--short", "-q", "HEAD"],
      { signal, timeoutMs: 5_000, env: GIT_ENGLISH_ENV },
    );
    if (headSym.exitCode === 0 && headSym.stdout.trim()) {
      return headSym.stdout.trim();
    }
    return null;
  }

  if (localBranchNames.has(baseRef)) {
    return baseRef;
  }

  if (baseRef.includes("/")) {
    const remoteCheck = await execCommand(
      "git",
      ["-C", repoPath, "rev-parse", "--verify", "--quiet", `refs/remotes/${baseRef}`],
      { signal, timeoutMs: 5_000, env: GIT_ENGLISH_ENV },
    );
    if (remoteCheck.exitCode === 0) {
      const slashIdx = baseRef.indexOf("/");
      const stripped = baseRef.slice(slashIdx + 1);
      return stripped || null;
    }
  }

  return null;
}

export function classifyBranchSafety(input: {
  name: string;
  isCurrent: boolean;
  checkedOutPath: string | null;
  isProtectedName: boolean;
  upstream: string | null;
  upstreamGone: boolean;
  upstreamAhead: number | null;
  merged: boolean | null;
  mergedInto: string | null;
  aheadCount: number | null;
}): { kind: BranchKind; safety: SafetyTier; reasons: string[] } {
  if (input.checkedOutPath !== null) {
    return {
      kind: "checked-out",
      safety: "danger",
      reasons: [input.isCurrent ? "checked out in main repo" : "checked out in worktree"],
    };
  }

  const reasons: string[] = [];
  if (input.isProtectedName) {
    reasons.push("protected branch name");
  }

  let kind: BranchKind;
  let safety: SafetyTier;

  if (input.merged === true) {
    kind = "merged";
    const baseLabel = input.mergedInto ?? "default branch";
    if (
      input.upstream &&
      !input.upstreamGone &&
      input.upstreamAhead !== null &&
      input.upstreamAhead > 0
    ) {
      safety = "caution";
      reasons.push(`merged into ${baseLabel}, ${input.upstreamAhead} ahead of upstream`);
    } else {
      safety = "safe";
      reasons.push(
        input.upstreamGone
          ? `merged into ${baseLabel}, upstream gone`
          : `merged into ${baseLabel}`,
      );
    }
  } else if (input.upstreamGone) {
    kind = "gone";
    safety = "caution";
    reasons.push(
      input.merged === false && input.mergedInto
        ? `upstream gone (unmerged in ${input.mergedInto})`
        : "upstream gone (squash-merged?)",
    );
  } else if (input.merged === false) {
    kind = "unmerged";
    if (
      input.upstream &&
      !input.upstreamGone &&
      (input.upstreamAhead === null || input.upstreamAhead === 0)
    ) {
      safety = "caution";
      reasons.push(`unmerged (synced with ${input.upstream})`);
    } else {
      safety = "danger";
      if (input.upstream && input.upstreamAhead !== null && input.upstreamAhead > 0) {
        reasons.push(`unmerged (${input.upstreamAhead} unpushed)`);
      } else if (input.aheadCount !== null && input.aheadCount > 0) {
        reasons.push(
          `unmerged (${input.aheadCount} local commit${input.aheadCount === 1 ? "" : "s"})`,
        );
      } else {
        reasons.push("unmerged local commits");
      }
    }
  } else {
    kind = "unmerged";
    if (
      input.upstream &&
      !input.upstreamGone &&
      (input.upstreamAhead === null || input.upstreamAhead === 0)
    ) {
      safety = "caution";
      reasons.push(`merge status unknown (synced with ${input.upstream})`);
    } else {
      safety = "danger";
      reasons.push("merge status unknown (unpushed)");
    }
  }

  if (input.isProtectedName) {
    safety = "danger";
  }

  return { kind, safety, reasons };
}

interface ParsedRefRow {
  name: string;
  fullSha: string;
  committerUnix: string;
  subject: string;
  upstream: string | null;
  track: string;
  isCurrent: boolean;
  rawWtPath: string;
}

async function listMergedBranches(
  repoPath: string,
  targetRef: string,
  signal?: AbortSignal,
): Promise<Set<string>> {
  const res = await execCommand(
    "git",
    ["-C", repoPath, "branch", "--merged", targetRef, "--format=%(refname:short)"],
    { signal, timeoutMs: 8_000, env: GIT_ENGLISH_ENV },
  );
  const set = new Set<string>();
  if (res.exitCode !== 0) return set;
  for (const line of res.stdout.split(/\r?\n/)) {
    const name = line.trim();
    if (name) set.add(name);
  }
  return set;
}

async function inspectRepoBranches(
  repo: DiscoveredRepo,
  baseRefCache: Map<string, string | null>,
  signal?: AbortSignal,
): Promise<BranchRecord[]> {
  let refRes = await execCommand(
    "git",
    ["-C", repo.path, "for-each-ref", `--format=${FOR_EACH_REF_FORMAT}`, "refs/heads"],
    { signal, timeoutMs: 10_000, env: GIT_ENGLISH_ENV },
  );
  if (refRes.exitCode !== 0 && !refRes.aborted) {
    refRes = await execCommand(
      "git",
      ["-C", repo.path, "for-each-ref", `--format=${FOR_EACH_REF_FORMAT_COMPAT}`, "refs/heads"],
      { signal, timeoutMs: 10_000, env: GIT_ENGLISH_ENV },
    );
  }
  if (refRes.exitCode !== 0 || !refRes.stdout.trim()) {
    return [];
  }

  const rows: ParsedRefRow[] = [];
  const localBranchNames = new Set<string>();

  for (const line of refRes.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const fields = line.split("\0");
    const name = fields[0]?.trim();
    if (!name) continue;
    localBranchNames.add(name);
    rows.push({
      name,
      fullSha: fields[1]?.trim() ?? "",
      committerUnix: fields[2]?.trim() ?? "",
      subject: fields[3]?.trim() ?? "",
      upstream: fields[4]?.trim() || null,
      track: fields[5]?.trim() ?? "",
      isCurrent: fields[6]?.trim() === "*",
      rawWtPath: fields[7]?.trim() ?? "",
    });
  }

  if (rows.length === 0) return [];

  const baseRef = await resolveDefaultBaseRef(repo.path, baseRefCache, signal);
  const defaultBranchName = await deriveDefaultBranchName(
    baseRef,
    repo.path,
    localBranchNames,
    signal,
  );

  const mergedIntoBase = baseRef
    ? await listMergedBranches(repo.path, baseRef, signal)
    : new Set<string>();
  const mergedIntoLocalDefault =
    baseRef &&
    defaultBranchName &&
    baseRef !== defaultBranchName &&
    localBranchNames.has(defaultBranchName)
      ? await listMergedBranches(repo.path, `refs/heads/${defaultBranchName}`, signal)
      : new Set<string>();

  const sourceHint = detectSourceHint(repo.path);
  const records: BranchRecord[] = [];

  for (const row of rows) {
    if (signal?.aborted) break;
    if (defaultBranchName && row.name === defaultBranchName) {
      continue;
    }

    const headSha = row.fullSha ? row.fullSha.slice(0, 7) : null;
    const lastCommitTimeMs = /^\d+$/.test(row.committerUnix)
      ? Number(row.committerUnix) * 1000
      : null;
    const lastCommitSubject = row.subject || null;
    const track = parseUpstreamTrack(row.track, Boolean(row.upstream));

    let checkedOutPath: string | null = null;
    if (row.rawWtPath) {
      checkedOutPath = existsSync(row.rawWtPath)
        ? safeRealpath(row.rawWtPath)
        : path.resolve(row.rawWtPath);
    } else if (row.isCurrent) {
      checkedOutPath = repo.path;
    }

    let merged: boolean | null = null;
    let mergedInto: string | null = null;
    if (baseRef) {
      if (mergedIntoBase.has(row.name)) {
        merged = true;
        mergedInto = baseRef;
      } else if (defaultBranchName && mergedIntoLocalDefault.has(row.name)) {
        merged = true;
        mergedInto = defaultBranchName;
      } else {
        merged = false;
        mergedInto = baseRef;
      }
    }

    let aheadCount: number | null = null;
    let behindCount: number | null = null;
    if (merged === false && baseRef) {
      const revListRes = await execCommand(
        "git",
        ["-C", repo.path, "rev-list", "--left-right", "--count", `${baseRef}...refs/heads/${row.name}`],
        { signal, timeoutMs: 5_000, env: GIT_ENGLISH_ENV },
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

    const isProtectedName = row.name === "main" || row.name === "master";
    const { kind, safety, reasons } = classifyBranchSafety({
      name: row.name,
      isCurrent: row.isCurrent,
      checkedOutPath,
      isProtectedName,
      upstream: row.upstream,
      upstreamGone: track.gone,
      upstreamAhead: track.ahead,
      merged,
      mergedInto,
      aheadCount,
    });

    records.push({
      id: `branch:${repo.path}::${row.name}`,
      kind,
      name: row.name,
      repoPath: repo.path,
      repoName: repo.name,
      headSha,
      isCurrent: row.isCurrent,
      checkedOutPath,
      isProtectedName,
      upstream: row.upstream,
      upstreamGone: track.gone,
      upstreamAhead: track.ahead,
      upstreamBehind: track.behind,
      merged,
      mergedInto,
      aheadCount,
      behindCount,
      lastCommitSubject,
      lastCommitTimeMs,
      lastActiveMs: lastCommitTimeMs,
      safety,
      safetyReasons: reasons,
      sourceHint,
    });
  }

  return records;
}

export async function inspectBranches(
  repos: readonly DiscoveredRepo[],
  options: {
    concurrency: number;
    signal?: AbortSignal;
    onProgress?: (event: ScanProgressEvent) => void;
  },
): Promise<BranchRecord[]> {
  const baseRefCache = new Map<string, string | null>();
  let completed = 0;

  const perRepo = await mapWithConcurrency(
    repos,
    options.concurrency,
    async (repo) => {
      const branches = await inspectRepoBranches(repo, baseRefCache, options.signal);
      completed++;
      options.onProgress?.({
        phase: "inspecting",
        completed,
        total: repos.length,
        currentPath: repo.path,
      });
      return branches;
    },
    options.signal,
  );

  return perRepo.flat();
}

export function filterBranches(
  records: readonly BranchRecord[],
  options: {
    mode?: BranchFilterMode;
    query?: string;
    olderThanMs?: number | null;
    nowMs?: number;
  },
): BranchRecord[] {
  const mode = options.mode ?? "all";
  const query = options.query?.trim().toLowerCase() ?? "";
  const olderThanMs = options.olderThanMs ?? null;
  const nowMs = options.nowMs ?? Date.now();

  return records.filter((r) => {
    if (mode === "safe" && r.safety !== "safe") return false;
    if (mode === "caution" && r.safety !== "caution") return false;
    if (mode === "danger" && r.safety !== "danger") return false;
    if (mode === "merged" && r.merged !== true) return false;
    if (mode === "gone" && !r.upstreamGone) return false;
    if (mode === "unmerged" && r.merged !== false) return false;
    if (mode === "checked-out" && r.checkedOutPath === null) return false;

    if (olderThanMs !== null && olderThanMs > 0) {
      if (r.lastActiveMs === null) return false;
      if (nowMs - r.lastActiveMs < olderThanMs) return false;
    }

    if (query.length > 0) {
      const haystack = [
        r.name,
        r.repoName,
        r.repoPath,
        r.upstream ?? "",
        r.lastCommitSubject ?? "",
        r.kind,
        r.safety,
        r.checkedOutPath ?? "",
        r.sourceHint ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });
}

const SAFETY_ORDER: Record<SafetyTier, number> = {
  safe: 0,
  caution: 1,
  danger: 2,
};

export function sortBranches(
  records: readonly BranchRecord[],
  field: BranchSortField,
): BranchRecord[] {
  const copy = [...records];
  copy.sort((a, b) => {
    switch (field) {
      case "safety": {
        const diff = SAFETY_ORDER[a.safety] - SAFETY_ORDER[b.safety];
        if (diff !== 0) return diff;
        const ageDiff =
          (a.lastActiveMs ?? Number.MAX_SAFE_INTEGER) -
          (b.lastActiveMs ?? Number.MAX_SAFE_INTEGER);
        if (ageDiff !== 0) return ageDiff;
        const repoCmp = a.repoName.localeCompare(b.repoName);
        if (repoCmp !== 0) return repoCmp;
        return a.name.localeCompare(b.name);
      }
      case "age": {
        const ageDiff =
          (a.lastActiveMs ?? Number.MAX_SAFE_INTEGER) -
          (b.lastActiveMs ?? Number.MAX_SAFE_INTEGER);
        if (ageDiff !== 0) return ageDiff;
        const repoCmp = a.repoName.localeCompare(b.repoName);
        if (repoCmp !== 0) return repoCmp;
        return a.name.localeCompare(b.name);
      }
      case "repo": {
        const repoCmp = a.repoName.localeCompare(b.repoName);
        if (repoCmp !== 0) return repoCmp;
        return a.name.localeCompare(b.name);
      }
      case "name":
      default: {
        const nameCmp = a.name.localeCompare(b.name);
        if (nameCmp !== 0) return nameCmp;
        return a.repoName.localeCompare(b.repoName);
      }
    }
  });
  return copy;
}

/**
 * Deletes selected local git branches gently (sequential execution, low process priority).
 * Never deletes branches checked out in the main repo or any worktree, and protects
 * `danger` branches unless `force` is set.
 */
export async function cleanBranches(
  targets: readonly BranchRecord[],
  options: BranchCleanOptions,
): Promise<BranchCleanSummary> {
  const results: BranchCleanItemResult[] = [];

  for (let i = 0; i < targets.length; i++) {
    if (options.signal?.aborted) break;
    const record = targets[i];
    options.onProgress?.({ type: "start", index: i + 1, total: targets.length, record });

    let result: BranchCleanItemResult;

    if (record.checkedOutPath !== null) {
      result = {
        record,
        status: "skipped",
        method: "checked-out",
        message: `Skipped (checked out at ${shortenHome(record.checkedOutPath)})`,
      };
    } else if (record.safety === "danger" && !options.force) {
      result = {
        record,
        status: "skipped",
        method: "protected",
        message: `Skipped (${record.safetyReasons.join("; ")}) — pass --force to delete`,
      };
    } else if (options.dryRun) {
      result = {
        record,
        status: "dry-run",
        method: record.merged === true ? "git branch -d" : "git branch -D",
      };
    } else if (record.merged === true) {
      const delRes = await execCommand(
        "git",
        ["-C", record.repoPath, "branch", "-d", record.name],
        {
          signal: options.signal,
          lowPriority: true,
          timeoutMs: 10_000,
          env: GIT_ENGLISH_ENV,
        },
      );
      if (delRes.exitCode === 0) {
        result = {
          record,
          status: "deleted",
          method: "git branch -d",
        };
      } else if (record.mergedInto) {
        const ancestorRes = await execCommand(
          "git",
          [
            "-C",
            record.repoPath,
            "merge-base",
            "--is-ancestor",
            `refs/heads/${record.name}`,
            record.mergedInto,
          ],
          {
            signal: options.signal,
            lowPriority: true,
            timeoutMs: 5_000,
            env: GIT_ENGLISH_ENV,
          },
        );
        if (ancestorRes.exitCode === 0) {
          const delForceRes = await execCommand(
            "git",
            ["-C", record.repoPath, "branch", "-D", record.name],
            {
              signal: options.signal,
              lowPriority: true,
              timeoutMs: 10_000,
              env: GIT_ENGLISH_ENV,
            },
          );
          if (delForceRes.exitCode === 0) {
            result = {
              record,
              status: "deleted",
              method: "git branch -D",
            };
          } else {
            result = {
              record,
              status: "failed",
              method: "error",
              message: delForceRes.stderr.trim() || "git branch -D failed",
            };
          }
        } else {
          result = {
            record,
            status: "failed",
            method: "error",
            message: delRes.stderr.trim() || "git branch -d failed",
          };
        }
      } else {
        result = {
          record,
          status: "failed",
          method: "error",
          message: delRes.stderr.trim() || "git branch -d failed",
        };
      }
    } else {
      const delForceRes = await execCommand(
        "git",
        ["-C", record.repoPath, "branch", "-D", record.name],
        {
          signal: options.signal,
          lowPriority: true,
          timeoutMs: 10_000,
          env: GIT_ENGLISH_ENV,
        },
      );
      if (delForceRes.exitCode === 0) {
        result = {
          record,
          status: "deleted",
          method: "git branch -D",
        };
      } else {
        result = {
          record,
          status: "failed",
          method: "error",
          message: delForceRes.stderr.trim() || "git branch -D failed",
        };
      }
    }

    results.push(result);
    options.onProgress?.({ type: "finish", index: i + 1, total: targets.length, result });

    if (options.pauseBetweenMs > 0 && i < targets.length - 1) {
      await yieldToEventLoop(options.pauseBetweenMs);
    }
  }

  let deletedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (const r of results) {
    if (r.status === "deleted" || r.status === "dry-run") {
      deletedCount++;
    } else if (r.status === "skipped") {
      skippedCount++;
    } else if (r.status === "failed") {
      failedCount++;
    }
  }

  return {
    results,
    deletedCount,
    skippedCount,
    failedCount,
  };
}
