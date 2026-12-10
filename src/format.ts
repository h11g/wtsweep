import os from "node:os";
import path from "node:path";
import { detectThemeFromEnv, type ResolvedTheme } from "./theme.js";
import type { BranchRecord, SafetyTier, WorktreeRecord } from "./types.js";

const useColor =
  process.stdout.isTTY &&
  process.env.NO_COLOR === undefined &&
  process.env.FORCE_COLOR !== "0";

export const ansi = {
  reset: useColor ? "\x1b[0m" : "",
  bold: useColor ? "\x1b[1m" : "",
  dim: useColor ? "\x1b[2m" : "",
  red: useColor ? "\x1b[31m" : "",
  green: useColor ? "\x1b[32m" : "",
  yellow: useColor ? "\x1b[33m" : "",
  blue: useColor ? "\x1b[34m" : "",
  magenta: useColor ? "\x1b[35m" : "",
  cyan: useColor ? "\x1b[36m" : "",
  gray: useColor ? "\x1b[90m" : "",
  bgBlue: useColor ? "\x1b[44m" : "",
  white: useColor ? "\x1b[37m" : "",
};

function tableTierColor(tier: SafetyTier, theme: ResolvedTheme): string {
  if (!useColor) return "";
  if (theme === "light") {
    if (tier === "safe") return "\x1b[38;5;28m";
    if (tier === "caution") return "\x1b[38;5;130m";
    return "\x1b[38;5;160m";
  }
  if (tier === "safe") return "\x1b[38;5;78m";
  if (tier === "caution") return "\x1b[38;5;221m";
  return "\x1b[38;5;203m";
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "...";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeTime(timestampMs: number | null, nowMs = Date.now()): string {
  if (timestampMs === null) return "-";
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  const diffYears = Math.floor(diffDays / 365);
  return `${diffYears}y ago`;
}

export function shortenHome(targetPath: string): string {
  const home = os.homedir();
  if (!home) return targetPath;
  if (targetPath === home) return "~";
  if (targetPath.startsWith(home + path.sep)) {
    return `~${targetPath.slice(home.length)}`;
  }
  return targetPath;
}

export function safetyBadge(safety: SafetyTier, colorize = true): string {
  const label = safety.toUpperCase().padEnd(7);
  if (!colorize) return label;
  if (safety === "safe") return `${ansi.green}${label}${ansi.reset}`;
  if (safety === "caution") return `${ansi.yellow}${label}${ansi.reset}`;
  return `${ansi.red}${label}${ansi.reset}`;
}

export function statusSummary(record: WorktreeRecord): string {
  if (record.kind === "prunable") return "prunable";
  if (record.kind === "orphan") return "orphan";

  const parts: string[] = [];
  if (record.locked) parts.push("locked");
  if (record.dirty) {
    const dirtyParts: string[] = [];
    if (record.modifiedCount > 0) dirtyParts.push(`${record.modifiedCount}M`);
    if (record.untrackedCount > 0) dirtyParts.push(`${record.untrackedCount}U`);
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

export function truncate(str: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (str.length <= maxWidth) return str;
  if (maxWidth === 1) return "…";
  return `${str.slice(0, maxWidth - 1)}…`;
}

export function truncateMiddle(str: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (str.length <= maxWidth) return str;
  if (maxWidth <= 3) return truncate(str, maxWidth);
  const tailLen = Math.max(6, Math.floor((maxWidth - 1) * 0.45));
  const headLen = Math.max(1, maxWidth - 1 - tailLen);
  if (headLen + 1 + tailLen > maxWidth) {
    return truncate(str, maxWidth);
  }
  return `${str.slice(0, headLen)}…${str.slice(str.length - tailLen)}`;
}

export function padRight(str: string, width: number): string {
  if (str.length >= width) return str.slice(0, width);
  return str + " ".repeat(width - str.length);
}

export function padLeft(str: string, width: number): string {
  if (str.length >= width) return str.slice(0, width);
  return " ".repeat(width - str.length) + str;
}

export function formatTable(
  records: readonly WorktreeRecord[],
  themeHint?: ResolvedTheme,
): string {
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
    r.kind === "prunable"
      ? "0 B"
      : r.sizeBytes === null
        ? "-"
        : formatBytes(r.sizeBytes),
    shortenHome(r.path) + (r.sourceHint ? ` [${r.sourceHint}]` : ""),
  ]);

  const widths = headers.map((h, i) =>
    Math.min(
      i === 7 ? 72 : 28,
      Math.max(h.length, ...rows.map((row) => row[i].length)),
    ),
  );

  const formatRow = (cols: string[]) =>
    cols.map((col, idx) => padRight(truncate(col, widths[idx]), widths[idx])).join("  ");

  const lines = [
    formatRow(headers),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map((row) => {
      const line = formatRow(row);
      if (!useColor) return line;
      const tier = row[0].toLowerCase() as SafetyTier;
      const color = tableTierColor(tier, theme);
      return `${color}${padRight(row[0], widths[0])}${ansi.reset}${line.slice(widths[0])}`;
    }),
  ];

  const totalBytes = records.reduce((acc, r) => acc + (r.sizeBytes ?? 0), 0);
  const hasUnknownSizes = records.some((r) => r.kind !== "prunable" && r.sizeBytes === null);
  const safeCount = records.filter((r) => r.safety === "safe").length;
  const cautionCount = records.filter((r) => r.safety === "caution").length;
  const dangerCount = records.filter((r) => r.safety === "danger").length;

  lines.push("");
  lines.push(
    `Total: ${records.length} worktrees (safe: ${safeCount}, caution: ${cautionCount}, danger: ${dangerCount}) | Disk usage: ${hasUnknownSizes && totalBytes === 0 ? "skipped (--no-size)" : formatBytes(totalBytes)}`,
  );

  return lines.join("\n");
}

export function branchStatusSummary(record: BranchRecord): string {
  if (record.checkedOutPath !== null) {
    return record.isCurrent ? "checked-out" : "checked-out (wt)";
  }

  const parts: string[] = [];
  if (record.merged === true) {
    parts.push("merged");
  } else if (record.merged === false) {
    parts.push("unmerged");
  } else {
    parts.push("unknown");
  }

  if (record.upstreamGone) {
    parts.push("gone");
  } else if (
    record.upstream &&
    record.merged === false &&
    (record.upstreamAhead === null || record.upstreamAhead === 0)
  ) {
    parts.push("synced");
  }

  if (record.upstreamAhead && record.upstreamAhead > 0) {
    parts.push(`↑${record.upstreamAhead}`);
  } else if (record.merged === false && record.aheadCount && record.aheadCount > 0) {
    parts.push(`ahead:${record.aheadCount}`);
  }

  return parts.join(" ");
}

export function formatBranchTable(
  records: readonly BranchRecord[],
  themeHint?: ResolvedTheme,
): string {
  if (records.length === 0) {
    return "No local branches found.";
  }

  const theme = themeHint ?? detectThemeFromEnv() ?? "dark";

  const headers = ["SAFETY", "KIND", "REPO", "BRANCH", "STATE", "AGE", "UPSTREAM", "COMMIT"];
  const rows = records.map((r) => [
    r.safety.toUpperCase(),
    r.kind,
    r.repoName,
    r.name,
    branchStatusSummary(r),
    formatRelativeTime(r.lastActiveMs),
    r.upstream ? `${r.upstream}${r.upstreamGone ? " [gone]" : ""}` : "-",
    r.lastCommitSubject ?? (r.headSha ? `@${r.headSha}` : "-"),
  ]);

  const widths = headers.map((h, i) =>
    Math.min(
      i === 7 ? 52 : 28,
      Math.max(h.length, ...rows.map((row) => row[i].length)),
    ),
  );

  const formatRow = (cols: string[]) =>
    cols.map((col, idx) => padRight(truncate(col, widths[idx]), widths[idx])).join("  ");

  const lines = [
    formatRow(headers),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map((row) => {
      const line = formatRow(row);
      if (!useColor) return line;
      const tier = row[0].toLowerCase() as SafetyTier;
      const color = tableTierColor(tier, theme);
      return `${color}${padRight(row[0], widths[0])}${ansi.reset}${line.slice(widths[0])}`;
    }),
  ];

  const safeCount = records.filter((r) => r.safety === "safe").length;
  const cautionCount = records.filter((r) => r.safety === "caution").length;
  const dangerCount = records.filter((r) => r.safety === "danger").length;
  const repoCount = new Set(records.map((r) => r.repoPath)).size;

  lines.push("");
  lines.push(
    `Total: ${records.length} branches (safe: ${safeCount}, caution: ${cautionCount}, danger: ${dangerCount}) across ${repoCount} repo(s)`,
  );

  return lines.join("\n");
}
