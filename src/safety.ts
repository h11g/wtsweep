import type { SafetyTier, WorktreeRecord } from "./types.js";

export type SortField = "safety" | "age" | "size" | "repo" | "path";
export type FilterMode = "all" | "safe" | "caution" | "danger" | "dirty" | "prunable" | "orphan";

export function classifySafety(record: {
  kind: WorktreeRecord["kind"];
  locked: boolean;
  dirty: boolean;
  modifiedCount: number;
  untrackedCount: number;
  merged: boolean | null;
  aheadCount: number | null;
}): { safety: SafetyTier; reasons: string[] } {
  const reasons: string[] = [];

  if (record.locked) {
    reasons.push("locked");
  }
  if (record.dirty) {
    const parts: string[] = [];
    if (record.modifiedCount > 0) parts.push(`${record.modifiedCount} modified`);
    if (record.untrackedCount > 0) parts.push(`${record.untrackedCount} untracked`);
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
    reasons.push(
      record.aheadCount && record.aheadCount > 0
        ? `unmerged (${record.aheadCount} ahead)`
        : "unmerged commits",
    );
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

export function parseDurationMs(spec: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h|d|w)\s*$/i.exec(spec);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 7 * 86_400_000,
  };
  return Math.round(num * multipliers[unit]);
}

export function filterRecords(
  records: readonly WorktreeRecord[],
  options: {
    mode?: FilterMode;
    query?: string;
    olderThanMs?: number | null;
    nowMs?: number;
  },
): WorktreeRecord[] {
  const mode = options.mode ?? "all";
  const query = options.query?.trim().toLowerCase() ?? "";
  const olderThanMs = options.olderThanMs ?? null;
  const nowMs = options.nowMs ?? Date.now();

  return records.filter((r) => {
    if (mode === "safe" && r.safety !== "safe") return false;
    if (mode === "caution" && r.safety !== "caution") return false;
    if (mode === "danger" && r.safety !== "danger") return false;
    if (mode === "dirty" && !r.dirty) return false;
    if (mode === "prunable" && r.kind !== "prunable") return false;
    if (mode === "orphan" && r.kind !== "orphan") return false;

    if (olderThanMs !== null && olderThanMs > 0) {
      if (r.lastActiveMs === null) return false;
      if (nowMs - r.lastActiveMs < olderThanMs) return false;
    }

    if (query.length > 0) {
      const haystack = [
        r.path,
        r.mainRepoName,
        r.mainRepoPath ?? "",
        r.branch ?? "",
        r.sourceHint ?? "",
        r.kind,
        r.safety,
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

export function sortRecords(
  records: readonly WorktreeRecord[],
  field: SortField,
): WorktreeRecord[] {
  const copy = [...records];
  copy.sort((a, b) => {
    switch (field) {
      case "safety": {
        const diff = SAFETY_ORDER[a.safety] - SAFETY_ORDER[b.safety];
        if (diff !== 0) return diff;
        return (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
      }
      case "size":
        return (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1);
      case "age":
        // Oldest first
        return (a.lastActiveMs ?? Number.MAX_SAFE_INTEGER) - (b.lastActiveMs ?? Number.MAX_SAFE_INTEGER);
      case "repo": {
        const repoCmp = a.mainRepoName.localeCompare(b.mainRepoName);
        if (repoCmp !== 0) return repoCmp;
        return a.path.localeCompare(b.path);
      }
      case "path":
      default:
        return a.path.localeCompare(b.path);
    }
  });
  return copy;
}
