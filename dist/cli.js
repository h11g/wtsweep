import { createRequire } from "node:module";
var __require = /* @__PURE__ */ createRequire(import.meta.url);

// src/cli.ts
import path7 from "node:path";

// src/branches.ts
import { existsSync as existsSync2, realpathSync } from "node:fs";
import path3 from "node:path";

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

// src/format.ts
import os from "node:os";
import path from "node:path";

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
  const home = os.homedir();
  if (!home)
    return targetPath;
  if (targetPath === home)
    return "~";
  if (targetPath.startsWith(home + path.sep)) {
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
function branchStatusSummary(record) {
  if (record.checkedOutPath !== null) {
    return record.isCurrent ? "checked-out" : "checked-out (wt)";
  }
  const parts = [];
  if (record.merged === true) {
    parts.push("merged");
  } else if (record.merged === false) {
    parts.push("unmerged");
  } else {
    parts.push("unknown");
  }
  if (record.upstreamGone) {
    parts.push("gone");
  } else if (record.upstream && record.merged === false && (record.upstreamAhead === null || record.upstreamAhead === 0)) {
    parts.push("synced");
  }
  if (record.upstreamAhead && record.upstreamAhead > 0) {
    parts.push(`↑${record.upstreamAhead}`);
  } else if (record.merged === false && record.aheadCount && record.aheadCount > 0) {
    parts.push(`ahead:${record.aheadCount}`);
  }
  return parts.join(" ");
}
function formatBranchTable(records, themeHint) {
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
    r.lastCommitSubject ?? (r.headSha ? `@${r.headSha}` : "-")
  ]);
  const widths = headers.map((h, i) => Math.min(i === 7 ? 52 : 28, Math.max(h.length, ...rows.map((row) => row[i].length))));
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
  const safeCount = records.filter((r) => r.safety === "safe").length;
  const cautionCount = records.filter((r) => r.safety === "caution").length;
  const dangerCount = records.filter((r) => r.safety === "danger").length;
  const repoCount = new Set(records.map((r) => r.repoPath)).size;
  lines.push("");
  lines.push(`Total: ${records.length} branches (safe: ${safeCount}, caution: ${cautionCount}, danger: ${dangerCount}) across ${repoCount} repo(s)`);
  return lines.join(`
`);
}

// src/inspector.ts
import { existsSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import os2 from "node:os";
import path2 from "node:path";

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
  const tmpDir = os2.tmpdir().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalized.startsWith("/tmp/") || normalized.startsWith("/private/tmp/") || tmpDir && normalized.startsWith(`${tmpDir}/`)) {
    return "tmp";
  }
  const home = os2.homedir().replace(/\\/g, "/").replace(/\/+$/, "");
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
    const st = await lstat(targetPath);
    return st.mtimeMs;
  } catch {
    return null;
  }
}
async function readHeadMetadata(gitdir) {
  if (!gitdir)
    return { branch: null, headSha: null, detached: false };
  try {
    const raw = (await readFile(path2.join(gitdir, "HEAD"), "utf8")).trim();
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
  const mainRepoName = raw.mainRepoPath ? path2.basename(raw.mainRepoPath) || raw.mainRepoPath : "<unknown>";
  const sourceHint = detectSourceHint(raw.path);
  if (raw.kind === "prunable") {
    const headMeta = await readHeadMetadata(raw.gitdir);
    const lastActiveMs = raw.gitdir ? await safeMtimeMs(raw.gitdir) : null;
    let merged = null;
    let mergedInto = null;
    const targetRef = headMeta.branch ? `refs/heads/${headMeta.branch}` : headMeta.headSha;
    if (raw.mainRepoPath && existsSync(raw.mainRepoPath) && targetRef) {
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
  const indexMtime = raw.gitdir ? await safeMtimeMs(path2.join(raw.gitdir, "index")) : null;
  if (raw.kind === "orphan") {
    const headMeta = await readHeadMetadata(raw.gitdir && existsSync(raw.gitdir) ? raw.gitdir : null);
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
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path2.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else {
        try {
          const st = await lstat(fullPath);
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

// src/branches.ts
var GIT_ENGLISH_ENV = {
  LC_ALL: "",
  LC_MESSAGES: "C",
  LANGUAGE: "C"
};
var FOR_EACH_REF_FORMAT = "%(refname:short)%00%(objectname)%00%(committerdate:unix)%00%(subject)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)%00%(worktreepath)";
var FOR_EACH_REF_FORMAT_COMPAT = "%(refname:short)%00%(objectname)%00%(committerdate:unix)%00%(subject)%00%(upstream:short)%00%(upstream:track)%00%(HEAD)";
function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return path3.resolve(target);
  }
}
function parseUpstreamTrack(track, hasUpstream) {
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
    behind: behindMatch ? Number(behindMatch[1]) : 0
  };
}
async function deriveDefaultBranchName(baseRef, repoPath, localBranchNames, signal) {
  if (!baseRef)
    return null;
  if (baseRef === "HEAD") {
    const headSym = await execCommand("git", ["-C", repoPath, "symbolic-ref", "--short", "-q", "HEAD"], { signal, timeoutMs: 5000, env: GIT_ENGLISH_ENV });
    if (headSym.exitCode === 0 && headSym.stdout.trim()) {
      return headSym.stdout.trim();
    }
    return null;
  }
  if (localBranchNames.has(baseRef)) {
    return baseRef;
  }
  if (baseRef.includes("/")) {
    const remoteCheck = await execCommand("git", ["-C", repoPath, "rev-parse", "--verify", "--quiet", `refs/remotes/${baseRef}`], { signal, timeoutMs: 5000, env: GIT_ENGLISH_ENV });
    if (remoteCheck.exitCode === 0) {
      const slashIdx = baseRef.indexOf("/");
      const stripped = baseRef.slice(slashIdx + 1);
      return stripped || null;
    }
  }
  return null;
}
function classifyBranchSafety(input) {
  if (input.checkedOutPath !== null) {
    return {
      kind: "checked-out",
      safety: "danger",
      reasons: [input.isCurrent ? "checked out in main repo" : "checked out in worktree"]
    };
  }
  const reasons = [];
  if (input.isProtectedName) {
    reasons.push("protected branch name");
  }
  let kind;
  let safety;
  if (input.merged === true) {
    kind = "merged";
    const baseLabel = input.mergedInto ?? "default branch";
    if (input.upstream && !input.upstreamGone && input.upstreamAhead !== null && input.upstreamAhead > 0) {
      safety = "caution";
      reasons.push(`merged into ${baseLabel}, ${input.upstreamAhead} ahead of upstream`);
    } else {
      safety = "safe";
      reasons.push(input.upstreamGone ? `merged into ${baseLabel}, upstream gone` : `merged into ${baseLabel}`);
    }
  } else if (input.upstreamGone) {
    kind = "gone";
    safety = "caution";
    reasons.push(input.merged === false && input.mergedInto ? `upstream gone (unmerged in ${input.mergedInto})` : "upstream gone (squash-merged?)");
  } else if (input.merged === false) {
    kind = "unmerged";
    if (input.upstream && !input.upstreamGone && (input.upstreamAhead === null || input.upstreamAhead === 0)) {
      safety = "caution";
      reasons.push(`unmerged (synced with ${input.upstream})`);
    } else {
      safety = "danger";
      if (input.upstream && input.upstreamAhead !== null && input.upstreamAhead > 0) {
        reasons.push(`unmerged (${input.upstreamAhead} unpushed)`);
      } else if (input.aheadCount !== null && input.aheadCount > 0) {
        reasons.push(`unmerged (${input.aheadCount} local commit${input.aheadCount === 1 ? "" : "s"})`);
      } else {
        reasons.push("unmerged local commits");
      }
    }
  } else {
    kind = "unmerged";
    if (input.upstream && !input.upstreamGone && (input.upstreamAhead === null || input.upstreamAhead === 0)) {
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
async function listMergedBranches(repoPath, targetRef, signal) {
  const res = await execCommand("git", ["-C", repoPath, "branch", "--merged", targetRef, "--format=%(refname:short)"], { signal, timeoutMs: 8000, env: GIT_ENGLISH_ENV });
  const set = new Set;
  if (res.exitCode !== 0)
    return set;
  for (const line of res.stdout.split(/\r?\n/)) {
    const name = line.trim();
    if (name)
      set.add(name);
  }
  return set;
}
async function inspectRepoBranches(repo, baseRefCache, signal) {
  let refRes = await execCommand("git", ["-C", repo.path, "for-each-ref", `--format=${FOR_EACH_REF_FORMAT}`, "refs/heads"], { signal, timeoutMs: 1e4, env: GIT_ENGLISH_ENV });
  if (refRes.exitCode !== 0 && !refRes.aborted) {
    refRes = await execCommand("git", ["-C", repo.path, "for-each-ref", `--format=${FOR_EACH_REF_FORMAT_COMPAT}`, "refs/heads"], { signal, timeoutMs: 1e4, env: GIT_ENGLISH_ENV });
  }
  if (refRes.exitCode !== 0 || !refRes.stdout.trim()) {
    return [];
  }
  const rows = [];
  const localBranchNames = new Set;
  for (const line of refRes.stdout.split(/\r?\n/)) {
    if (!line)
      continue;
    const fields = line.split("\x00");
    const name = fields[0]?.trim();
    if (!name)
      continue;
    localBranchNames.add(name);
    rows.push({
      name,
      fullSha: fields[1]?.trim() ?? "",
      committerUnix: fields[2]?.trim() ?? "",
      subject: fields[3]?.trim() ?? "",
      upstream: fields[4]?.trim() || null,
      track: fields[5]?.trim() ?? "",
      isCurrent: fields[6]?.trim() === "*",
      rawWtPath: fields[7]?.trim() ?? ""
    });
  }
  if (rows.length === 0)
    return [];
  const baseRef = await resolveDefaultBaseRef(repo.path, baseRefCache, signal);
  const defaultBranchName = await deriveDefaultBranchName(baseRef, repo.path, localBranchNames, signal);
  const mergedIntoBase = baseRef ? await listMergedBranches(repo.path, baseRef, signal) : new Set;
  const mergedIntoLocalDefault = baseRef && defaultBranchName && baseRef !== defaultBranchName && localBranchNames.has(defaultBranchName) ? await listMergedBranches(repo.path, `refs/heads/${defaultBranchName}`, signal) : new Set;
  const sourceHint = detectSourceHint(repo.path);
  const records = [];
  for (const row of rows) {
    if (signal?.aborted)
      break;
    if (defaultBranchName && row.name === defaultBranchName) {
      continue;
    }
    const headSha = row.fullSha ? row.fullSha.slice(0, 7) : null;
    const lastCommitTimeMs = /^\d+$/.test(row.committerUnix) ? Number(row.committerUnix) * 1000 : null;
    const lastCommitSubject = row.subject || null;
    const track = parseUpstreamTrack(row.track, Boolean(row.upstream));
    let checkedOutPath = null;
    if (row.rawWtPath) {
      checkedOutPath = existsSync2(row.rawWtPath) ? safeRealpath(row.rawWtPath) : path3.resolve(row.rawWtPath);
    } else if (row.isCurrent) {
      checkedOutPath = repo.path;
    }
    let merged = null;
    let mergedInto = null;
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
    let aheadCount = null;
    let behindCount = null;
    if (merged === false && baseRef) {
      const revListRes = await execCommand("git", ["-C", repo.path, "rev-list", "--left-right", "--count", `${baseRef}...refs/heads/${row.name}`], { signal, timeoutMs: 5000, env: GIT_ENGLISH_ENV });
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
      aheadCount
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
      sourceHint
    });
  }
  return records;
}
async function inspectBranches(repos, options) {
  const baseRefCache = new Map;
  let completed = 0;
  const perRepo = await mapWithConcurrency(repos, options.concurrency, async (repo) => {
    const branches = await inspectRepoBranches(repo, baseRefCache, options.signal);
    completed++;
    options.onProgress?.({
      phase: "inspecting",
      completed,
      total: repos.length,
      currentPath: repo.path
    });
    return branches;
  }, options.signal);
  return perRepo.flat();
}
function filterBranches(records, options) {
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
    if (mode === "merged" && r.merged !== true)
      return false;
    if (mode === "gone" && !r.upstreamGone)
      return false;
    if (mode === "unmerged" && r.merged !== false)
      return false;
    if (mode === "checked-out" && r.checkedOutPath === null)
      return false;
    if (olderThanMs !== null && olderThanMs > 0) {
      if (r.lastActiveMs === null)
        return false;
      if (nowMs - r.lastActiveMs < olderThanMs)
        return false;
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
        r.sourceHint ?? ""
      ].join(" ").toLowerCase();
      if (!haystack.includes(query))
        return false;
    }
    return true;
  });
}
var SAFETY_ORDER2 = {
  safe: 0,
  caution: 1,
  danger: 2
};
function sortBranches(records, field) {
  const copy = [...records];
  copy.sort((a, b) => {
    switch (field) {
      case "safety": {
        const diff = SAFETY_ORDER2[a.safety] - SAFETY_ORDER2[b.safety];
        if (diff !== 0)
          return diff;
        const ageDiff = (a.lastActiveMs ?? Number.MAX_SAFE_INTEGER) - (b.lastActiveMs ?? Number.MAX_SAFE_INTEGER);
        if (ageDiff !== 0)
          return ageDiff;
        const repoCmp = a.repoName.localeCompare(b.repoName);
        if (repoCmp !== 0)
          return repoCmp;
        return a.name.localeCompare(b.name);
      }
      case "age": {
        const ageDiff = (a.lastActiveMs ?? Number.MAX_SAFE_INTEGER) - (b.lastActiveMs ?? Number.MAX_SAFE_INTEGER);
        if (ageDiff !== 0)
          return ageDiff;
        const repoCmp = a.repoName.localeCompare(b.repoName);
        if (repoCmp !== 0)
          return repoCmp;
        return a.name.localeCompare(b.name);
      }
      case "repo": {
        const repoCmp = a.repoName.localeCompare(b.repoName);
        if (repoCmp !== 0)
          return repoCmp;
        return a.name.localeCompare(b.name);
      }
      case "name":
      default: {
        const nameCmp = a.name.localeCompare(b.name);
        if (nameCmp !== 0)
          return nameCmp;
        return a.repoName.localeCompare(b.repoName);
      }
    }
  });
  return copy;
}
async function cleanBranches(targets, options) {
  const results = [];
  for (let i = 0;i < targets.length; i++) {
    if (options.signal?.aborted)
      break;
    const record = targets[i];
    options.onProgress?.({ type: "start", index: i + 1, total: targets.length, record });
    let result;
    if (record.checkedOutPath !== null) {
      result = {
        record,
        status: "skipped",
        method: "checked-out",
        message: `Skipped (checked out at ${shortenHome(record.checkedOutPath)})`
      };
    } else if (record.safety === "danger" && !options.force) {
      result = {
        record,
        status: "skipped",
        method: "protected",
        message: `Skipped (${record.safetyReasons.join("; ")}) — pass --force to delete`
      };
    } else if (options.dryRun) {
      result = {
        record,
        status: "dry-run",
        method: record.merged === true ? "git branch -d" : "git branch -D"
      };
    } else if (record.merged === true) {
      const delRes = await execCommand("git", ["-C", record.repoPath, "branch", "-d", record.name], {
        signal: options.signal,
        lowPriority: true,
        timeoutMs: 1e4,
        env: GIT_ENGLISH_ENV
      });
      if (delRes.exitCode === 0) {
        result = {
          record,
          status: "deleted",
          method: "git branch -d"
        };
      } else if (record.mergedInto) {
        const ancestorRes = await execCommand("git", [
          "-C",
          record.repoPath,
          "merge-base",
          "--is-ancestor",
          `refs/heads/${record.name}`,
          record.mergedInto
        ], {
          signal: options.signal,
          lowPriority: true,
          timeoutMs: 5000,
          env: GIT_ENGLISH_ENV
        });
        if (ancestorRes.exitCode === 0) {
          const delForceRes = await execCommand("git", ["-C", record.repoPath, "branch", "-D", record.name], {
            signal: options.signal,
            lowPriority: true,
            timeoutMs: 1e4,
            env: GIT_ENGLISH_ENV
          });
          if (delForceRes.exitCode === 0) {
            result = {
              record,
              status: "deleted",
              method: "git branch -D"
            };
          } else {
            result = {
              record,
              status: "failed",
              method: "error",
              message: delForceRes.stderr.trim() || "git branch -D failed"
            };
          }
        } else {
          result = {
            record,
            status: "failed",
            method: "error",
            message: delRes.stderr.trim() || "git branch -d failed"
          };
        }
      } else {
        result = {
          record,
          status: "failed",
          method: "error",
          message: delRes.stderr.trim() || "git branch -d failed"
        };
      }
    } else {
      const delForceRes = await execCommand("git", ["-C", record.repoPath, "branch", "-D", record.name], {
        signal: options.signal,
        lowPriority: true,
        timeoutMs: 1e4,
        env: GIT_ENGLISH_ENV
      });
      if (delForceRes.exitCode === 0) {
        result = {
          record,
          status: "deleted",
          method: "git branch -D"
        };
      } else {
        result = {
          record,
          status: "failed",
          method: "error",
          message: delForceRes.stderr.trim() || "git branch -D failed"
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
    failedCount
  };
}

// src/cleaner.ts
import { existsSync as existsSync4 } from "node:fs";
import { lstat as lstat2, mkdir, readdir as readdir2, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path5 from "node:path";

// src/config.ts
import { existsSync as existsSync3, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os3 from "node:os";
import path4 from "node:path";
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
  return envHome && envHome.trim().length > 0 ? envHome : os3.homedir();
}
function getConfigPath() {
  const xdgConfig = process.env.XDG_CONFIG_HOME;
  const base = xdgConfig && xdgConfig.trim().length > 0 ? xdgConfig : path4.join(getHomeDir(), ".config");
  return path4.join(base, "wtsweep", "config.json");
}
function getDefaultScanRoots() {
  const candidates = [getHomeDir(), os3.tmpdir()];
  const unique = [];
  const seen = new Set;
  for (const dir of candidates) {
    if (!dir)
      continue;
    const resolved = path4.resolve(dir);
    if (!seen.has(resolved) && existsSync3(resolved)) {
      seen.add(resolved);
      unique.push(resolved);
    }
  }
  return unique;
}
function loadConfig(configPath = getConfigPath()) {
  try {
    if (!existsSync3(configPath)) {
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
  const dir = path4.dirname(configPath);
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
    const abs = path4.resolve(expanded);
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
    return path4.join(getHomeDir(), inputPath.slice(2));
  }
  return inputPath;
}
function clampInt(value, min, max, fallback) {
  if (typeof value !== "number" || !Number.isFinite(value))
    return fallback;
  const rounded = Math.trunc(value);
  return Math.min(max, Math.max(min, rounded));
}

// src/cleaner.ts
async function gentleRemoveDir(targetDir, signal) {
  if (!existsSync4(targetDir))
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
      entries = await readdir2(current.dir, { withFileTypes: true });
    } catch {
      stack.pop();
      continue;
    }
    for (const entry of entries) {
      if (signal?.aborted)
        throw new Error("Aborted");
      const entryPath = path5.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        stack.push({ dir: entryPath, expanded: false });
      } else {
        try {
          await unlink(entryPath);
        } catch {
          try {
            const st = await lstat2(entryPath);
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
  const baseName = path5.basename(targetPath) || "worktree";
  const uniqueName = buildUniqueTrashName(baseName);
  if (trashDirOverride) {
    await mkdir(trashDirOverride, { recursive: true });
    const destination = path5.join(trashDirOverride, uniqueName);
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
    const trashDir = path5.join(getHomeDir(), ".Trash");
    const destination = path5.join(trashDir, uniqueName);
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
    const xdgData = process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim().length > 0 ? process.env.XDG_DATA_HOME : path5.join(getHomeDir(), ".local", "share");
    const trashFilesDir = path5.join(xdgData, "Trash", "files");
    const trashInfoDir = path5.join(xdgData, "Trash", "info");
    await mkdir(trashFilesDir, { recursive: true });
    await mkdir(trashInfoDir, { recursive: true });
    const destination = path5.join(trashFilesDir, uniqueName);
    const deletionDate = new Date().toISOString().slice(0, 19);
    const trashInfoContent = `[Trash Info]
Path=${encodeURI(targetPath)}
DeletionDate=${deletionDate}
`;
    try {
      await rename(targetPath, destination);
      await writeFile(path5.join(trashInfoDir, `${uniqueName}.trashinfo`), trashInfoContent, "utf8");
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
        await writeFile(path5.join(trashInfoDir, `${uniqueName}.trashinfo`), trashInfoContent, "utf8");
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
        if (record.locked && record.gitdir && existsSync4(path5.join(record.gitdir, "locked"))) {
          await unlink(path5.join(record.gitdir, "locked"));
        }
        if (record.mainRepoPath && existsSync4(record.mainRepoPath)) {
          reposToPrune.add(record.mainRepoPath);
        } else if (record.gitdir && existsSync4(record.gitdir)) {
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
        if (record.mainRepoPath && existsSync4(record.mainRepoPath)) {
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
          if (options.force || !existsSync4(record.path)) {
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
import { existsSync as existsSync5, lstatSync, readFileSync as readFileSync2, realpathSync as realpathSync2 } from "node:fs";
import { lstat as lstat3, readdir as readdir3, readFile as readFile2 } from "node:fs/promises";
import path6 from "node:path";
function safeRealpath2(target) {
  try {
    return realpathSync2(target);
  } catch {
    return path6.resolve(target);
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
  const commondirFile = path6.join(gitdir, "commondir");
  if (existsSync5(commondirFile)) {
    try {
      const rel = readFileSync2(commondirFile, "utf8").trim();
      const commonDir = path6.resolve(gitdir, rel);
      if (path6.basename(commonDir) === ".git") {
        return path6.dirname(commonDir);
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
  if (path6.basename(normalized) === ".git") {
    return path6.dirname(normalized);
  }
  return normalized;
}
function isExcluded(dirPath, dirName, excludeNames, excludePaths) {
  if (excludeNames.has(dirName))
    return true;
  const normalized = path6.resolve(dirPath);
  for (const prefix of excludePaths) {
    if (normalized === prefix || normalized.startsWith(prefix + path6.sep)) {
      return true;
    }
  }
  return false;
}
async function discoverWorkspace(options) {
  const excludeNames = new Set(DEFAULT_EXCLUDE_DIR_NAMES);
  const excludePaths = [];
  for (const entry of options.excludes) {
    const trimmed = entry.trim();
    if (!trimmed)
      continue;
    if (trimmed.includes("/") || trimmed.includes("\\")) {
      excludePaths.push(path6.resolve(trimmed));
    } else {
      excludeNames.add(trimmed);
    }
  }
  const discovered = new Map;
  const repos = new Map;
  const visitedRealDirs = new Set;
  const inspectedMainGitDirs = new Set;
  const addRepo = (repoPath, gitDir, bare) => {
    const realRepoPath = safeRealpath2(repoPath);
    const realGitDir = safeRealpath2(gitDir);
    if (!repos.has(realGitDir)) {
      repos.set(realGitDir, {
        path: realRepoPath,
        gitDir: realGitDir,
        name: path6.basename(realRepoPath) || realRepoPath,
        bare
      });
    }
  };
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
    const realGitDir = safeRealpath2(gitDir);
    if (inspectedMainGitDirs.has(realGitDir))
      return;
    inspectedMainGitDirs.add(realGitDir);
    const worktreesMetaDir = path6.join(realGitDir, "worktrees");
    if (!existsSync5(worktreesMetaDir))
      return;
    let entries;
    try {
      entries = await readdir3(worktreesMetaDir);
    } catch {
      return;
    }
    for (const wtName of entries) {
      if (options.signal?.aborted)
        return;
      const metaDir = path6.join(worktreesMetaDir, wtName);
      try {
        const metaStat = await lstat3(metaDir);
        if (!metaStat.isDirectory())
          continue;
      } catch {
        continue;
      }
      const gitdirPtrFile = path6.join(metaDir, "gitdir");
      if (!existsSync5(gitdirPtrFile))
        continue;
      let targetGitFileRaw = "";
      try {
        targetGitFileRaw = (await readFile2(gitdirPtrFile, "utf8")).trim();
      } catch {
        continue;
      }
      if (!targetGitFileRaw)
        continue;
      const resolvedGitFile = path6.isAbsolute(targetGitFileRaw) ? path6.resolve(targetGitFileRaw) : path6.resolve(metaDir, targetGitFileRaw);
      const wtPath = stripTrailingGitSuffix(resolvedGitFile);
      const canonicalWtPath = existsSync5(wtPath) ? safeRealpath2(wtPath) : wtPath;
      const lockedFile = path6.join(metaDir, "locked");
      let locked = false;
      let lockReason = null;
      if (existsSync5(lockedFile)) {
        locked = true;
        try {
          lockReason = (await readFile2(lockedFile, "utf8")).trim() || null;
        } catch {
          lockReason = null;
        }
      }
      const wtExists = existsSync5(wtPath) && existsSync5(resolvedGitFile);
      if (wtExists) {
        addRecord({
          id: `path:${canonicalWtPath}`,
          kind: "linked",
          path: canonicalWtPath,
          gitdir: metaDir,
          mainRepoPath: safeRealpath2(mainRepoPath),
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
          mainRepoPath: safeRealpath2(mainRepoPath),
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
      content = await readFile2(dotGitPath, "utf8");
    } catch {
      return;
    }
    const rawGitdir = parseGitdirFileContent(content);
    if (!rawGitdir)
      return;
    const resolvedGitdir = path6.isAbsolute(rawGitdir) ? path6.resolve(rawGitdir) : path6.resolve(wtDir, rawGitdir);
    if (!isWorktreeGitdirPath(resolvedGitdir)) {
      return;
    }
    const canonicalWtPath = safeRealpath2(wtDir);
    const worktreeName = path6.basename(resolvedGitdir);
    const mainRepoPath = deriveMainRepoFromGitdir(resolvedGitdir);
    const gitdirExists = existsSync5(resolvedGitdir);
    if (gitdirExists && mainRepoPath && existsSync5(mainRepoPath)) {
      const hasDotGitDir = existsSync5(path6.join(mainRepoPath, ".git"));
      const mainGitDir = hasDotGitDir ? path6.join(mainRepoPath, ".git") : mainRepoPath;
      addRepo(mainRepoPath, mainGitDir, !hasDotGitDir);
      await inspectRepoWorktreesDir(mainGitDir, mainRepoPath);
      if (!discovered.has(`path:${canonicalWtPath}`)) {
        const lockedFile = path6.join(resolvedGitdir, "locked");
        let locked = false;
        let lockReason = null;
        if (existsSync5(lockedFile)) {
          locked = true;
          try {
            lockReason = (await readFile2(lockedFile, "utf8")).trim() || null;
          } catch {
            lockReason = null;
          }
        }
        addRecord({
          id: `path:${canonicalWtPath}`,
          kind: "linked",
          path: canonicalWtPath,
          gitdir: safeRealpath2(resolvedGitdir),
          mainRepoPath: safeRealpath2(mainRepoPath),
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
    const resolved = path6.resolve(root);
    if (!existsSync5(resolved))
      continue;
    try {
      const stat = lstatSync(resolved);
      if (!stat.isDirectory())
        continue;
    } catch {
      continue;
    }
    const real = safeRealpath2(resolved);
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
          foundCount: options.progressTarget === "repos" ? repos.size : discovered.size,
          currentDir: dir
        });
        await yieldToEventLoop(0);
      }
      let entries;
      try {
        entries = await readdir3(dir, { withFileTypes: true });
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
          const dotGitPath = path6.join(dir, ".git");
          if (entry.isFile()) {
            isLinkedWorktreeDir = true;
            await inspectDotGitFile(dir, dotGitPath);
          } else if (entry.isDirectory()) {
            addRepo(dir, dotGitPath, false);
            await inspectRepoWorktreesDir(dotGitPath, dir);
          } else if (entry.isSymbolicLink()) {
            try {
              const st = lstatSync(safeRealpath2(dotGitPath));
              if (st.isFile()) {
                isLinkedWorktreeDir = true;
                await inspectDotGitFile(dir, dotGitPath);
              } else if (st.isDirectory()) {
                addRepo(dir, dotGitPath, false);
                await inspectRepoWorktreesDir(dotGitPath, dir);
              }
            } catch {}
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
        if (!entry.isDirectory())
          continue;
        if (entry.name === ".git")
          continue;
        if (isLinkedWorktreeDir && !entry.name.startsWith("."))
          continue;
        const childPath = path6.join(dir, entry.name);
        if (isExcluded(childPath, entry.name, excludeNames, excludePaths)) {
          continue;
        }
        const realChild = safeRealpath2(childPath);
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
    foundCount: options.progressTarget === "repos" ? repos.size : discovered.size,
    currentDir: ""
  });
  return {
    worktrees: Array.from(discovered.values()).sort((a, b) => a.path.localeCompare(b.path)),
    repos: Array.from(repos.values()).sort((a, b) => a.path.localeCompare(b.path))
  };
}
async function discoverWorktrees(options) {
  return (await discoverWorkspace(options)).worktrees;
}
async function discoverRepositories(options) {
  return (await discoverWorkspace({ ...options, progressTarget: "repos" })).repos;
}

// src/tui.ts
import readline from "node:readline";
var FILTER_ORDER = ["all", "safe", "caution", "danger", "dirty", "prunable", "orphan"];
var SORT_ORDER = ["safety", "size", "age", "repo", "path"];
var BRANCH_FILTER_ORDER = [
  "all",
  "safe",
  "caution",
  "danger",
  "merged",
  "gone",
  "unmerged",
  "checked-out"
];
var BRANCH_SORT_ORDER = ["safety", "age", "repo", "name"];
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
function createBranchListState() {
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
    statusLine: "Initializing branch scan..."
  };
}
function clampListView(state) {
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
function refreshVisibleState(state) {
  const filtered = filterRecords(state.allRecords, { mode: state.filterMode, query: state.searchQuery });
  state.visibleRecords = sortRecords(filtered, state.sortField);
  clampListView(state);
}
function refreshBranchVisibleState(state) {
  const filtered = filterBranches(state.allRecords, { mode: state.filterMode, query: state.searchQuery });
  state.visibleRecords = sortBranches(filtered, state.sortField);
  clampListView(state);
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
function getRepoKey(item) {
  return item.mainRepoPath ?? item.repoPath ?? item.mainRepoName ?? item.repoName ?? "";
}
function getRepoDisplayName(item) {
  return item.mainRepoName ?? item.repoName ?? "<unknown>";
}
function toggleRepoVisible(state) {
  const current = state.visibleRecords[state.cursor];
  if (!current)
    return null;
  state.visualAnchor = null;
  const repoKey = getRepoKey(current);
  const matching = state.visibleRecords.filter((rec) => getRepoKey(rec) === repoKey);
  const allSelected = matching.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of matching) {
    if (allSelected)
      state.selectedIds.delete(rec.id);
    else
      state.selectedIds.add(rec.id);
  }
  return { repoName: getRepoDisplayName(current), count: matching.length, selected: !allSelected };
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
function pruneCleanedBranches(state, results) {
  const removedIds = new Set;
  for (const item of results) {
    if (item.status === "deleted") {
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
  refreshBranchVisibleState(state);
  return removedIds.size;
}
async function runTui(options) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Interactive TUI requires a TTY terminal. Use `wtsweep scan` or `wtsweep clean` in scripts.");
  }
  let activeTheme = await resolveTerminalTheme(options.theme);
  let UI = getTuiPalette(activeTheme);
  let mode = options.initialMode ?? "worktrees";
  let screen = "loading";
  const wtState = createListState();
  const brState = createBranchListState();
  let cachedWorktrees = [];
  let cachedRepos = [];
  let wtLoaded = false;
  let brLoaded = false;
  let spinnerTick = 0;
  let searchDraft = "";
  let searchQueryBeforeEdit = "";
  let trashMode = options.initialTrash;
  let deleteBranches = options.initialDeleteBranches;
  let confirmMode = mode;
  let confirmWorktreeTargets = [];
  let confirmBranchTargets = [];
  let confirmFromCursor = false;
  let confirmInput = "";
  let sizingProgress = { completed: 0, total: 0, active: false };
  let cleanMode = mode;
  let cleanProgress = { index: 0, total: 0, currentPath: "" };
  let cleanResults = [];
  let cleanSummary = null;
  let branchCleanProgress = { index: 0, total: 0, currentBranch: "" };
  let branchCleanResults = [];
  let branchCleanSummary = null;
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
  const activeState = () => mode === "worktrees" ? wtState : brState;
  const refreshActiveVisible = () => {
    if (mode === "worktrees") {
      refreshVisibleState(wtState);
    } else {
      refreshBranchVisibleState(brState);
    }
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
  const loadWorktrees = async (signal) => {
    screen = "loading";
    wtState.statusLine = `Inspecting ${cachedWorktrees.length} worktree(s)...`;
    requestRender();
    wtState.allRecords = await inspectWorktrees(cachedWorktrees, {
      concurrency: options.config.scanConcurrency,
      signal,
      onProgress: (ev) => {
        if (ev.phase === "inspecting") {
          wtState.statusLine = `Inspecting git status (${ev.completed}/${ev.total}): ${truncateMiddle(shortenHome(ev.currentPath), 48)}`;
          requestRender();
        }
      }
    });
    if (signal.aborted)
      return;
    wtLoaded = true;
    refreshVisibleState(wtState);
    screen = "list";
    wtState.statusLine = "Scan complete";
    requestRender();
    if (options.computeSize && wtState.allRecords.some((r) => r.kind !== "prunable")) {
      const sizeTargets = wtState.allRecords.filter((r) => r.kind !== "prunable");
      sizingProgress = { completed: 0, total: sizeTargets.length, active: true };
      requestRender();
      computeSizesInBackground(wtState.allRecords, {
        concurrency: options.config.sizeConcurrency,
        signal: sizeAbort.signal,
        onUpdate: (_rec, completed, total) => {
          sizingProgress = { completed, total, active: completed < total };
          if (wtState.sortField === "size" && wtState.visualAnchor === null) {
            refreshVisibleState(wtState);
          }
          requestRender();
        }
      }).then(() => {
        sizingProgress.active = false;
        if (wtState.sortField === "size" && wtState.visualAnchor === null) {
          refreshVisibleState(wtState);
        }
        requestRender();
      });
    }
  };
  const loadBranches = async (signal) => {
    screen = "loading";
    brState.statusLine = `Inspecting branches across ${cachedRepos.length} repo(s)...`;
    requestRender();
    brState.allRecords = await inspectBranches(cachedRepos, {
      concurrency: options.config.scanConcurrency,
      signal,
      onProgress: (ev) => {
        if (ev.phase === "inspecting") {
          brState.statusLine = `Inspecting branches (${ev.completed}/${ev.total}): ${truncateMiddle(shortenHome(ev.currentPath), 48)}`;
          requestRender();
        }
      }
    });
    if (signal.aborted)
      return;
    brLoaded = true;
    refreshBranchVisibleState(brState);
    screen = "list";
    brState.statusLine = "Scan complete";
    requestRender();
  };
  const startScan = async () => {
    scanAbort?.abort();
    sizeAbort?.abort();
    scanAbort = new AbortController;
    sizeAbort = new AbortController;
    const signal = scanAbort.signal;
    screen = "loading";
    wtState.allRecords = [];
    wtState.visibleRecords = [];
    wtState.selectedIds.clear();
    wtState.cursor = 0;
    wtState.scrollOffset = 0;
    wtState.visualAnchor = null;
    brState.allRecords = [];
    brState.visibleRecords = [];
    brState.selectedIds.clear();
    brState.cursor = 0;
    brState.scrollOffset = 0;
    brState.visualAnchor = null;
    cachedWorktrees = [];
    cachedRepos = [];
    wtLoaded = false;
    brLoaded = false;
    confirmWorktreeTargets = [];
    confirmBranchTargets = [];
    confirmFromCursor = false;
    sizingProgress = { completed: 0, total: 0, active: false };
    activeState().statusLine = mode === "branches" ? "Scanning directories for git repositories..." : "Scanning directories for git worktrees...";
    requestRender();
    try {
      const workspace = await discoverWorkspace({
        roots: options.roots,
        excludes: options.excludes,
        maxDepth: options.config.maxDepth,
        concurrency: options.config.scanConcurrency,
        progressTarget: mode === "branches" ? "repos" : "worktrees",
        signal,
        onProgress: (ev) => {
          if (ev.phase === "discovering") {
            activeState().statusLine = `Dirs scanned: ${ev.dirsScanned} │ Found: ${ev.foundCount} │ ${truncateMiddle(shortenHome(ev.currentDir), 48)}`;
            requestRender();
          }
        }
      });
      if (signal.aborted)
        return;
      cachedWorktrees = workspace.worktrees;
      cachedRepos = workspace.repos;
      if (mode === "worktrees") {
        await loadWorktrees(signal);
      } else {
        await loadBranches(signal);
      }
    } catch (err) {
      if (!signal.aborted) {
        screen = "list";
        activeState().statusLine = `Scan error: ${err instanceof Error ? err.message : String(err)}`;
        requestRender();
      }
    }
  };
  const switchMode = async (nextMode) => {
    if (mode === nextMode)
      return;
    mode = nextMode;
    const loaded = mode === "worktrees" ? wtLoaded : brLoaded;
    if (loaded) {
      requestRender();
      return;
    }
    scanAbort?.abort();
    scanAbort = new AbortController;
    const signal = scanAbort.signal;
    try {
      if (mode === "worktrees") {
        await loadWorktrees(signal);
      } else {
        await loadBranches(signal);
      }
    } catch (err) {
      if (!signal.aborted) {
        screen = "list";
        activeState().statusLine = `Scan error: ${err instanceof Error ? err.message : String(err)}`;
        requestRender();
      }
    }
  };
  const getSelectedWorktrees = () => wtState.allRecords.filter((r) => wtState.selectedIds.has(r.id));
  const getSelectedBranches = () => brState.allRecords.filter((r) => brState.selectedIds.has(r.id));
  const startWorktreeClean = async (targets, forceDanger) => {
    sizeAbort?.abort();
    cleanAbort = new AbortController;
    cleanMode = "worktrees";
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
    if (cleanSummary.removedCount > 0) {
      brLoaded = false;
    }
    screen = "summary";
    requestRender();
  };
  const startBranchClean = async (targets, forceDanger) => {
    cleanAbort = new AbortController;
    cleanMode = "branches";
    screen = "cleaning";
    branchCleanResults = [];
    branchCleanSummary = null;
    branchCleanProgress = { index: 0, total: targets.length, currentBranch: "" };
    requestRender();
    branchCleanSummary = await cleanBranches(targets, {
      force: forceDanger,
      dryRun: false,
      pauseBetweenMs: 40,
      signal: cleanAbort.signal,
      onProgress: (ev) => {
        if (ev.type === "start") {
          branchCleanProgress = {
            index: ev.index,
            total: ev.total,
            currentBranch: `${ev.record.repoName}: ${ev.record.name}`
          };
        } else {
          branchCleanResults.push(ev.result);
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
    const currentState = activeState();
    const pushLine = (line, bgSeq) => {
      frameLines.push(fitAnsiLine(line, cols, bgSeq));
    };
    const wtTab = mode === "worktrees" ? `${UI.bold}${UI.fgAccent}[Worktrees]${UI.reset}` : `${UI.fgMuted}Worktrees${UI.reset}`;
    const brTab = mode === "branches" ? `${UI.bold}${UI.fgAccent}[Branches]${UI.reset}` : `${UI.fgMuted}Branches${UI.reset}`;
    const brand = `${UI.bold}${UI.fgAccent}wtsweep${UI.reset} ${wtTab} ${UI.fgRule}/${UI.reset} ${brTab}`;
    if (mode === "worktrees") {
      const selected = getSelectedWorktrees();
      const selectedBytes = selected.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
      const modePills = [
        `Selected ${UI.bold}${UI.fgAccent}${selected.length}${UI.reset} ${UI.fgMuted}(${formatBytes(selectedBytes)})${UI.reset}`,
        `Trash ${trashMode ? `${UI.fgSafe}ON${UI.reset}` : `${UI.fgMuted}OFF${UI.reset}`}`,
        `DelBranch ${deleteBranches ? `${UI.fgSafe}ON${UI.reset}` : `${UI.fgMuted}OFF${UI.reset}`}`,
        `Filter ${UI.fgWarn}${wtState.filterMode}${UI.reset}`,
        `Sort ${UI.fgWarn}${wtState.sortField}${UI.reset}`,
        `Theme ${UI.fgMuted}${activeTheme}${UI.reset}`
      ].join(` ${UI.fgRule}│${UI.reset} `);
      pushLine(`${brand}   ${modePills}`);
    } else {
      const selected = getSelectedBranches();
      const modePills = [
        `Selected ${UI.bold}${UI.fgAccent}${selected.length}${UI.reset}`,
        `Filter ${UI.fgWarn}${brState.filterMode}${UI.reset}`,
        `Sort ${UI.fgWarn}${brState.sortField}${UI.reset}`,
        `Theme ${UI.fgMuted}${activeTheme}${UI.reset}`
      ].join(` ${UI.fgRule}│${UI.reset} `);
      pushLine(`${brand}   ${modePills}`);
    }
    if (screen === "loading") {
      pushLine(`${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${currentState.statusLine}`);
    } else if (screen === "search") {
      pushLine(`${UI.fgSearch}Search (live):${UI.reset} "${searchDraft}" ${UI.fgMuted}(${currentState.visibleRecords.length}/${currentState.allRecords.length} match · Enter apply · Esc cancel)${UI.reset}`);
    } else if (currentState.searchQuery) {
      pushLine(`${UI.fgSearch}Search:${UI.reset} "${currentState.searchQuery}" ${UI.fgMuted}(${currentState.visibleRecords.length}/${currentState.allRecords.length} shown · / edit · Esc clear)${UI.reset}`);
    } else if (mode === "worktrees") {
      const totalBytes = wtState.allRecords.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
      const safeCount = wtState.allRecords.filter((r) => r.safety === "safe").length;
      const warnCount = wtState.allRecords.filter((r) => r.safety === "caution").length;
      const riskCount = wtState.allRecords.filter((r) => r.safety === "danger").length;
      const counts = `${wtState.allRecords.length} worktrees (${UI.fgSafe}${safeCount} safe${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgWarn}${warnCount} warn${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgRisk}${riskCount} risk${UI.reset})`;
      const sizePart = !options.computeSize ? `${UI.fgMuted}sizing skipped (--no-size)${UI.reset}` : sizingProgress.active ? `${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${UI.fgMuted}sizing ${sizingProgress.completed}/${sizingProgress.total}${UI.reset}` : `${UI.fgMuted}disk ${formatBytes(totalBytes)}${UI.reset}`;
      const msgPart = wtState.statusLine && wtState.statusLine !== "Scan complete" ? ` ${UI.fgRule}│${UI.reset} ${UI.fgAccent}${wtState.statusLine}${UI.reset}` : "";
      pushLine(`${counts} ${UI.fgRule}│${UI.reset} ${sizePart}${msgPart}`);
    } else {
      const safeCount = brState.allRecords.filter((r) => r.safety === "safe").length;
      const warnCount = brState.allRecords.filter((r) => r.safety === "caution").length;
      const riskCount = brState.allRecords.filter((r) => r.safety === "danger").length;
      const repoCount = new Set(brState.allRecords.map((r) => r.repoPath)).size;
      const counts = `${brState.allRecords.length} branches (${UI.fgSafe}${safeCount} safe${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgWarn}${warnCount} warn${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgRisk}${riskCount} risk${UI.reset})`;
      const repoPart = `${UI.fgMuted}${repoCount} repo(s)${UI.reset}`;
      const msgPart = brState.statusLine && brState.statusLine !== "Scan complete" ? ` ${UI.fgRule}│${UI.reset} ${UI.fgAccent}${brState.statusLine}${UI.reset}` : "";
      pushLine(`${counts} ${UI.fgRule}│${UI.reset} ${repoPart}${msgPart}`);
    }
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
    if (screen === "loading") {
      pushLine("");
      pushLine(`  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} ${mode === "branches" ? "Discovering repositories & branches" : "Discovering worktrees"} gently (nice -n 15)...${UI.reset}`);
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
      pushLine(`    ${UI.bold}Tab / 1 / 2${UI.reset}         Switch between Worktrees and Branches`);
      pushLine(`    ${UI.bold}d / ↵ / Del${UI.reset}         Clean selected items, visual range, or current row`);
      pushLine(`    ${UI.bold}/  f  s${UI.reset}             Live search · Cycle filter · Cycle sort`);
      pushLine(`    ${UI.bold}t  b  c  r${UI.reset}          Toggle Trash · DelBranch (worktrees) · Theme · Rescan`);
      while (frameLines.length < rows - 2)
        pushLine("");
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      pushLine(`  ${UI.fgMuted}Press Esc, ?, Space, or Enter to return to list${UI.reset}`);
      flushFrame(frameLines, rows, cols);
      return;
    }
    if (screen === "cleaning" || screen === "summary") {
      pushLine("");
      if (cleanMode === "worktrees") {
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
      } else {
        if (screen === "cleaning") {
          pushLine(`  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} Deleting branches sequentially (${branchCleanProgress.index}/${branchCleanProgress.total})${UI.reset}`);
          pushLine(`  ${UI.fgMuted}${truncate(branchCleanProgress.currentBranch, cols - 4)}${UI.reset}`);
        } else if (branchCleanSummary) {
          pushLine(`  ${UI.fgSafe}✓ Done${UI.reset}  Deleted: ${UI.bold}${branchCleanSummary.deletedCount}${UI.reset}  │  Skipped: ${branchCleanSummary.skippedCount}  │  Failed: ${branchCleanSummary.failedCount}`);
        }
        pushLine("");
        const maxLogRows = Math.max(4, rows - frameLines.length - 3);
        const recent = branchCleanResults.slice(-maxLogRows);
        for (const item of recent) {
          const icon = item.status === "failed" ? `${UI.fgRisk}✕${UI.reset}` : item.status === "skipped" ? `${UI.fgWarn}↷${UI.reset}` : `${UI.fgSafe}✓${UI.reset}`;
          const detail = item.message ? ` ${UI.fgMuted}(${truncate(item.message, 36)})${UI.reset}` : ` ${UI.fgMuted}(${item.method})${UI.reset}`;
          pushLine(`  ${icon} ${padRight(item.status, 8)} ${truncate(`${item.record.repoName}: ${item.record.name}`, Math.max(20, cols - 52))}${detail}`);
        }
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
      const sourceNote = confirmFromCursor ? ` ${UI.fgMuted}(current row)${UI.reset}` : "";
      if (confirmMode === "worktrees") {
        const targetBytes = confirmWorktreeTargets.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
        const dangerItems = confirmWorktreeTargets.filter((r) => r.dirty || r.locked);
        pushLine("");
        pushLine(`  ${UI.bold}${UI.fgStrong}Confirm Cleanup${UI.reset}`);
        pushLine(`  Targets: ${UI.bold}${confirmWorktreeTargets.length}${UI.reset} worktree(s)${sourceNote}  │  Estimated space: ${UI.bold}${formatBytes(targetBytes)}${UI.reset}`);
        pushLine(`  Action:  ${trashMode ? `${UI.fgSafe}Move to OS Trash + prune${UI.reset}` : `${UI.fgRisk}Permanent Delete${UI.reset}`}${deleteBranches ? ` ${UI.fgMuted}+ delete merged branches${UI.reset}` : ""}`);
        pushLine("");
        const maxPreviewItems = Math.max(3, rows - 13);
        for (const item of confirmWorktreeTargets.slice(0, maxPreviewItems)) {
          const tag = item.safety === "danger" ? `${UI.fgRisk}▲ risk${UI.reset}` : item.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgSafe}● safe${UI.reset}`;
          pushLine(`    ${tag}  ${truncateMiddle(shortenHome(item.path), Math.max(20, cols - 42))} ${UI.fgMuted}(${item.safetyReasons.join(", ")})${UI.reset}`);
        }
        if (confirmWorktreeTargets.length > maxPreviewItems) {
          pushLine(`    ${UI.fgMuted}… and ${confirmWorktreeTargets.length - maxPreviewItems} more${UI.reset}`);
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
      } else {
        const dangerItems = confirmBranchTargets.filter((r) => r.safety === "danger");
        const checkedOutCount = confirmBranchTargets.filter((r) => r.checkedOutPath !== null).length;
        pushLine("");
        pushLine(`  ${UI.bold}${UI.fgStrong}Confirm Branch Cleanup${UI.reset}`);
        pushLine(`  Targets: ${UI.bold}${confirmBranchTargets.length}${UI.reset} branch(es)${sourceNote}`);
        pushLine(`  Action:  ${UI.fgWarn}Delete local branch refs (git branch -d / -D)${UI.reset}`);
        pushLine("");
        const maxPreviewItems = Math.max(3, rows - 13);
        for (const item of confirmBranchTargets.slice(0, maxPreviewItems)) {
          const tag = item.safety === "danger" ? `${UI.fgRisk}▲ risk${UI.reset}` : item.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgSafe}● safe${UI.reset}`;
          pushLine(`    ${tag}  ${truncate(`${item.repoName}: ${item.name}`, Math.max(20, cols - 44))} ${UI.fgMuted}(${item.safetyReasons.join(", ")})${UI.reset}`);
        }
        if (confirmBranchTargets.length > maxPreviewItems) {
          pushLine(`    ${UI.fgMuted}… and ${confirmBranchTargets.length - maxPreviewItems} more${UI.reset}`);
        }
        while (frameLines.length < rows - 4)
          pushLine("");
        pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
        if (dangerItems.length > 0) {
          const checkedNote = checkedOutCount > 0 ? ` (${checkedOutCount} checked out will still be skipped)` : "";
          pushLine(`  ${UI.fgRisk}${UI.bold}WARNING:${UI.reset} ${dangerItems.length} branch(es) are unmerged, protected, or checked out${checkedNote}.`);
          pushLine(`  Type ${UI.bold}FORCE${UI.reset} + Enter to proceed, or Esc to cancel: ${confirmInput}_`);
        } else {
          pushLine(`  Press ${UI.bold}[y / Enter]${UI.reset} to confirm, or ${UI.bold}[n / Esc]${UI.reset} to cancel.`);
          pushLine("");
        }
      }
      flushFrame(frameLines, rows, cols);
      return;
    }
    const topChromeLines = 4;
    const bottomChromeLines = 7;
    const listHeight = Math.max(4, rows - topChromeLines - bottomChromeLines);
    if (currentState.cursor < currentState.scrollOffset) {
      currentState.scrollOffset = currentState.cursor;
    }
    if (currentState.cursor >= currentState.scrollOffset + listHeight) {
      currentState.scrollOffset = currentState.cursor - listHeight + 1;
    }
    const rangeBounds = getVisualRangeBounds(currentState.visualAnchor, currentState.cursor, currentState.visibleRecords.length);
    if (mode === "worktrees") {
      const repoW = cols >= 110 ? 18 : 15;
      const branchW = cols >= 120 ? 22 : 16;
      const stateW = 19;
      const ageW = 7;
      const sizeW = 8;
      const prefixW = 13;
      const gapsW = 5;
      const pathW = Math.max(14, cols - prefixW - repoW - branchW - stateW - ageW - sizeW - gapsW);
      pushLine(`  ${UI.fgMuted}SEL RISK   ${padRight("REPO", repoW)} ${padRight("BRANCH", branchW)} ${padRight("STATE", stateW)} ${padRight("AGE", ageW)} ${padLeft("SIZE", sizeW)} PATH${UI.reset}`);
      if (wtState.visibleRecords.length === 0) {
        pushLine("");
        pushLine(`  ${UI.fgMuted}No worktrees match the current filter.${UI.reset}`);
        for (let i = 2;i < listHeight; i++)
          pushLine("");
      } else {
        for (let rowIdx = 0;rowIdx < listHeight; rowIdx++) {
          const idx = wtState.scrollOffset + rowIdx;
          if (idx >= wtState.visibleRecords.length) {
            pushLine("");
            continue;
          }
          const rec = wtState.visibleRecords[idx];
          const isCursor = idx === wtState.cursor;
          const isSelected = wtState.selectedIds.has(rec.id);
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
      const current = wtState.visibleRecords[wtState.cursor];
      if (current) {
        const pos = `${wtState.cursor + 1}/${wtState.visibleRecords.length}`;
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
    } else {
      const repoW = cols >= 110 ? 18 : 15;
      const branchW = cols >= 120 ? 28 : 20;
      const stateW = 19;
      const ageW = 7;
      const prefixW = 13;
      const gapsW = 4;
      const extraW = Math.max(16, cols - prefixW - repoW - branchW - stateW - ageW - gapsW);
      pushLine(`  ${UI.fgMuted}SEL RISK   ${padRight("REPO", repoW)} ${padRight("BRANCH", branchW)} ${padRight("STATE", stateW)} ${padRight("AGE", ageW)} UPSTREAM / COMMIT${UI.reset}`);
      if (brState.visibleRecords.length === 0) {
        pushLine("");
        pushLine(`  ${UI.fgMuted}No local branches match the current filter.${UI.reset}`);
        for (let i = 2;i < listHeight; i++)
          pushLine("");
      } else {
        for (let rowIdx = 0;rowIdx < listHeight; rowIdx++) {
          const idx = brState.scrollOffset + rowIdx;
          if (idx >= brState.visibleRecords.length) {
            pushLine("");
            continue;
          }
          const rec = brState.visibleRecords[idx];
          const isCursor = idx === brState.cursor;
          const isSelected = brState.selectedIds.has(rec.id);
          const inRange = rangeBounds !== null && idx >= rangeBounds.start && idx <= rangeBounds.end;
          const cursorBar = isCursor ? `${UI.fgAccent}┃${UI.reset}` : inRange ? `${UI.fgAccent}▌${UI.reset}` : " ";
          const checkbox = isSelected ? `${UI.fgAccent}[●]${UI.reset}` : inRange ? `${UI.fgAccent}[◆]${UI.reset}` : `${UI.fgMuted}[ ]${UI.reset}`;
          const riskBadge = rec.safety === "safe" ? `${UI.fgSafe}● safe${UI.reset}` : rec.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgRisk}▲ risk${UI.reset}`;
          const repoCol = padRight(truncate(rec.repoName, repoW), repoW);
          const branchCol = padRight(truncate(rec.name, branchW), branchW);
          const stateCol = padRight(truncate(branchStatusSummary(rec), stateW), stateW);
          const ageCol = padRight(formatRelativeTime(rec.lastActiveMs), ageW);
          const upstreamLabel = rec.upstream ? `${rec.upstream}${rec.upstreamGone ? " [gone]" : ""}` : "";
          const subjectLabel = rec.lastCommitSubject ?? "";
          let extraDisplay = "";
          if (upstreamLabel && subjectLabel) {
            const combined = `${upstreamLabel} · ${subjectLabel}`;
            extraDisplay = truncate(combined, extraW);
          } else {
            extraDisplay = truncate(upstreamLabel || subjectLabel || "-", extraW);
          }
          const line = `${cursorBar} ${checkbox} ${riskBadge} ${isCursor ? UI.fgStrong : UI.fgText}${repoCol} ${branchCol} ${UI.fgMuted}${stateCol}${UI.reset} ${isCursor ? UI.fgStrong : UI.fgText}${ageCol} ${UI.fgMuted}${extraDisplay}`;
          const rowBg = isCursor ? UI.bgCursor : inRange ? UI.bgRange : undefined;
          pushLine(line, rowBg);
        }
      }
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      const current = brState.visibleRecords[brState.cursor];
      if (current) {
        const pos = `${brState.cursor + 1}/${brState.visibleRecords.length}`;
        const tierText = current.safety === "safe" ? `${UI.fgSafe}● safe${UI.reset}` : current.safety === "caution" ? `${UI.fgWarn}◐ warn${UI.reset}` : `${UI.fgRisk}▲ risk${UI.reset}`;
        const mergedText = current.merged === true ? current.mergedInto ?? "yes" : current.merged === false ? "no" : "unknown";
        const trackParts = [];
        if (current.upstreamGone)
          trackParts.push("gone");
        else {
          if (current.upstreamAhead)
            trackParts.push(`ahead ${current.upstreamAhead}`);
          if (current.upstreamBehind)
            trackParts.push(`behind ${current.upstreamBehind}`);
        }
        const upstreamDisplay = current.upstream ? `${current.upstream}${trackParts.length > 0 ? ` (${trackParts.join(", ")})` : ""}` : "none";
        pushLine(`  ${UI.bold}${UI.fgAccent}Inspector${UI.reset} ${UI.fgMuted}[${pos}]${UI.reset}  ${tierText} ${UI.fgMuted}· ${current.safetyReasons.join(", ")}${UI.reset}`);
        pushLine(`  ${UI.fgMuted}Branch${UI.reset} ${truncate(current.name, Math.floor(cols * 0.42))}${current.headSha ? ` (${current.headSha})` : ""}  ${UI.fgMuted}Kind${UI.reset} ${current.kind}  ${UI.fgMuted}Merged${UI.reset} ${mergedText}`);
        pushLine(`  ${UI.fgMuted}Repo  ${UI.reset} ${truncateMiddle(shortenHome(current.repoPath), Math.floor(cols * 0.42))}  ${UI.fgMuted}Upstream${UI.reset} ${truncate(upstreamDisplay, Math.max(16, Math.floor(cols * 0.35)))}`);
        if (current.checkedOutPath) {
          pushLine(`  ${UI.fgMuted}WtPath${UI.reset} ${truncateMiddle(shortenHome(current.checkedOutPath), Math.floor(cols * 0.42))}  ${UI.fgMuted}Commit${UI.reset} ${truncate(current.lastCommitSubject ?? "-", Math.max(16, Math.floor(cols * 0.35)))}`);
        } else {
          pushLine(`  ${UI.fgMuted}Commit${UI.reset} ${truncate(current.lastCommitSubject ?? "-", cols - 10)}`);
        }
      } else {
        pushLine(`  ${UI.fgMuted}No branch selected.${UI.reset}`);
        pushLine("");
        pushLine("");
        pushLine("");
      }
    }
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
    if (screen === "search") {
      pushLine(`  ${UI.fgSearch}Search:${UI.reset} ${searchDraft}_  ${UI.fgMuted}(Enter apply · Ctrl+U clear · Esc cancel)${UI.reset}`);
    } else if (rangeBounds !== null) {
      const rangeCount = rangeBounds.end - rangeBounds.start + 1;
      pushLine(`  ${UI.fgAccent}${UI.bold}VISUAL (${rangeCount} in range)${UI.reset} ${UI.fgMuted}· ↑↓/jk/g/G Extend · Space/v Commit · d/↵ Clean · Esc Cancel${UI.reset}`);
    } else {
      const help = cols >= 120 ? "↑↓/jk Move · Space Sel · v Range · a Safe · V All · m Repo · Tab Mode · / Find · f Flt · s Sort · d/↵ Del · ? Help · q" : cols >= 96 ? "Space Sel · v Range · a Safe · Tab Mode · / Find · f Flt · s Sort · d/↵ Del · ? Help · q Quit" : "Space Sel · a Safe · Tab Mode · / Find · d/↵ Del · ? · q";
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
      if (mode === "worktrees") {
        const resolved = resolveCleanTargets(wtState);
        if (resolved.targets.length === 0) {
          wtState.statusLine = "Nothing to clean";
          return;
        }
        confirmMode = "worktrees";
        confirmWorktreeTargets = resolved.targets;
        confirmBranchTargets = [];
        confirmFromCursor = resolved.fromCursor;
        confirmInput = "";
        screen = "confirm";
      } else {
        const resolved = resolveCleanTargets(brState);
        if (resolved.targets.length === 0) {
          brState.statusLine = "Nothing to clean";
          return;
        }
        confirmMode = "branches";
        confirmBranchTargets = resolved.targets;
        confirmWorktreeTargets = [];
        confirmFromCursor = resolved.fromCursor;
        confirmInput = "";
        screen = "confirm";
      }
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
          if (cleanMode === "worktrees") {
            const removed = pruneCleanedRecords(wtState, cleanResults);
            confirmWorktreeTargets = [];
            confirmFromCursor = false;
            screen = "list";
            wtState.statusLine = cleanSummary ? `Cleaned ${removed} worktree(s) · Freed ${formatBytes(cleanSummary.freedBytes)}` : "Returned to list";
          } else {
            const deleted = pruneCleanedBranches(brState, branchCleanResults);
            confirmBranchTargets = [];
            confirmFromCursor = false;
            screen = "list";
            brState.statusLine = branchCleanSummary ? `Deleted ${deleted} branch(es)` : "Returned to list";
          }
          requestRender();
        }
        return;
      }
      const currentState = activeState();
      if (screen === "search") {
        if (key.name === "escape") {
          currentState.searchQuery = searchQueryBeforeEdit;
          currentState.visualAnchor = null;
          screen = "list";
          refreshActiveVisible();
          requestRender();
        } else if (key.name === "return" || key.name === "enter") {
          currentState.searchQuery = searchDraft.trim();
          currentState.visualAnchor = null;
          screen = "list";
          refreshActiveVisible();
          requestRender();
        } else if (key.ctrl && key.name === "u") {
          searchDraft = "";
          currentState.searchQuery = "";
          currentState.visualAnchor = null;
          refreshActiveVisible();
          requestRender();
        } else if (key.name === "backspace") {
          searchDraft = searchDraft.slice(0, -1);
          currentState.searchQuery = searchDraft.trim();
          currentState.visualAnchor = null;
          refreshActiveVisible();
          requestRender();
        } else if (str && !key.ctrl && !key.meta && str >= " ") {
          searchDraft += str;
          currentState.searchQuery = searchDraft.trim();
          currentState.visualAnchor = null;
          refreshActiveVisible();
          requestRender();
        }
        return;
      }
      if (screen === "confirm") {
        const hasDanger = confirmMode === "worktrees" ? confirmWorktreeTargets.some((r) => r.dirty || r.locked) : confirmBranchTargets.some((r) => r.safety === "danger");
        if (key.name === "escape") {
          confirmInput = "";
          confirmWorktreeTargets = [];
          confirmBranchTargets = [];
          confirmFromCursor = false;
          screen = "list";
          requestRender();
          return;
        }
        if (hasDanger) {
          if (key.name === "return" || key.name === "enter") {
            if (confirmInput.trim() === "FORCE") {
              confirmInput = "";
              if (confirmMode === "worktrees") {
                startWorktreeClean(confirmWorktreeTargets, true);
              } else {
                startBranchClean(confirmBranchTargets, true);
              }
            } else {
              confirmInput = "";
              confirmWorktreeTargets = [];
              confirmBranchTargets = [];
              confirmFromCursor = false;
              screen = "list";
              currentState.statusLine = "Cancelled: confirmation did not match FORCE.";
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
            if (confirmMode === "worktrees") {
              startWorktreeClean(confirmWorktreeTargets, false);
            } else {
              startBranchClean(confirmBranchTargets, false);
            }
          } else if (str === "n" || str === "N") {
            confirmWorktreeTargets = [];
            confirmBranchTargets = [];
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
      if (key.name === "tab") {
        switchMode(mode === "worktrees" ? "branches" : "worktrees");
        return;
      }
      if (str === "1") {
        switchMode("worktrees");
        return;
      }
      if (str === "2") {
        switchMode("branches");
        return;
      }
      if (key.name === "escape") {
        if (currentState.visualAnchor !== null) {
          currentState.visualAnchor = null;
          currentState.statusLine = "Cancelled range selection";
          requestRender();
        } else if (currentState.searchQuery) {
          currentState.searchQuery = "";
          refreshActiveVisible();
          requestRender();
        }
        return;
      }
      if (key.shift && key.name === "up" || str === "K") {
        stepSelect(currentState, -1);
        requestRender();
        return;
      }
      if (key.shift && key.name === "down" || str === "J") {
        stepSelect(currentState, 1);
        requestRender();
        return;
      }
      if (key.name === "up" || str === "k") {
        if (currentState.visibleRecords.length > 0) {
          currentState.cursor = Math.max(0, currentState.cursor - 1);
          requestRender();
        }
        return;
      }
      if (key.name === "down" || str === "j") {
        if (currentState.visibleRecords.length > 0) {
          currentState.cursor = Math.min(currentState.visibleRecords.length - 1, currentState.cursor + 1);
          requestRender();
        }
        return;
      }
      if (key.name === "pageup") {
        currentState.cursor = Math.max(0, currentState.cursor - 10);
        requestRender();
        return;
      }
      if (key.name === "pagedown") {
        currentState.cursor = Math.min(Math.max(0, currentState.visibleRecords.length - 1), currentState.cursor + 10);
        requestRender();
        return;
      }
      if (key.name === "home" || str === "g") {
        currentState.cursor = 0;
        requestRender();
        return;
      }
      if (key.name === "end" || str === "G") {
        currentState.cursor = Math.max(0, currentState.visibleRecords.length - 1);
        requestRender();
        return;
      }
      if (str === "v") {
        if (currentState.visibleRecords.length > 0) {
          const itemNoun = mode === "worktrees" ? "worktree(s)" : "branch(es)";
          if (currentState.visualAnchor === null) {
            currentState.visualAnchor = currentState.cursor;
            currentState.statusLine = "Range select: move cursor, then Space/v to select or d/Enter to clean";
          } else {
            const res = commitVisualRange(currentState);
            currentState.statusLine = `${res.selected ? "Selected" : "Deselected"} ${res.count} ${itemNoun} in range`;
          }
          requestRender();
        }
        return;
      }
      if (str === " ") {
        if (currentState.visualAnchor !== null) {
          const itemNoun = mode === "worktrees" ? "worktree(s)" : "branch(es)";
          const res = commitVisualRange(currentState);
          currentState.statusLine = `${res.selected ? "Selected" : "Deselected"} ${res.count} ${itemNoun} in range`;
          requestRender();
          return;
        }
        const current = currentState.visibleRecords[currentState.cursor];
        if (current) {
          if (currentState.selectedIds.has(current.id))
            currentState.selectedIds.delete(current.id);
          else
            currentState.selectedIds.add(current.id);
          if (currentState.cursor < currentState.visibleRecords.length - 1)
            currentState.cursor++;
          requestRender();
        }
        return;
      }
      if (key.ctrl && key.name === "a" || str === "V") {
        const res = toggleAllVisible(currentState);
        const itemNoun = mode === "worktrees" ? "worktree" : "branch";
        currentState.statusLine = res.count === 0 ? `No visible ${mode}` : `${res.selected ? "Selected" : "Deselected"} ${res.count} visible ${itemNoun}(s)`;
        requestRender();
        return;
      }
      if (str === "a") {
        const added = selectSafeVisible(currentState);
        const itemNoun = mode === "worktrees" ? "worktree" : "branch";
        currentState.statusLine = added > 0 ? `Selected ${added} safe ${itemNoun}(s)` : `No additional safe ${mode} in current view`;
        requestRender();
        return;
      }
      if (str === "i") {
        const count = invertVisibleSelection(currentState);
        currentState.statusLine = `Inverted selection in view (${count} selected)`;
        requestRender();
        return;
      }
      if (str === "m") {
        const res = toggleRepoVisible(currentState);
        if (res) {
          currentState.statusLine = `${res.selected ? "Selected" : "Deselected"} ${res.count} item(s) in ${res.repoName}`;
          requestRender();
        }
        return;
      }
      if (str === "A") {
        currentState.selectedIds.clear();
        currentState.visualAnchor = null;
        currentState.statusLine = "Cleared selection";
        requestRender();
        return;
      }
      if (str === "f") {
        if (mode === "worktrees") {
          const nextIdx = (FILTER_ORDER.indexOf(wtState.filterMode) + 1) % FILTER_ORDER.length;
          wtState.filterMode = FILTER_ORDER[nextIdx];
          wtState.visualAnchor = null;
          refreshVisibleState(wtState);
        } else {
          const nextIdx = (BRANCH_FILTER_ORDER.indexOf(brState.filterMode) + 1) % BRANCH_FILTER_ORDER.length;
          brState.filterMode = BRANCH_FILTER_ORDER[nextIdx];
          brState.visualAnchor = null;
          refreshBranchVisibleState(brState);
        }
        requestRender();
        return;
      }
      if (str === "s") {
        if (mode === "worktrees") {
          const nextIdx = (SORT_ORDER.indexOf(wtState.sortField) + 1) % SORT_ORDER.length;
          wtState.sortField = SORT_ORDER[nextIdx];
          wtState.visualAnchor = null;
          refreshVisibleState(wtState);
        } else {
          const nextIdx = (BRANCH_SORT_ORDER.indexOf(brState.sortField) + 1) % BRANCH_SORT_ORDER.length;
          brState.sortField = BRANCH_SORT_ORDER[nextIdx];
          brState.visualAnchor = null;
          refreshBranchVisibleState(brState);
        }
        requestRender();
        return;
      }
      if (str === "/") {
        searchQueryBeforeEdit = currentState.searchQuery;
        searchDraft = currentState.searchQuery;
        screen = "search";
        requestRender();
        return;
      }
      if (str === "t" && mode === "worktrees") {
        trashMode = !trashMode;
        requestRender();
        return;
      }
      if (str === "b" && mode === "worktrees") {
        deleteBranches = !deleteBranches;
        requestRender();
        return;
      }
      if (str === "c") {
        activeTheme = activeTheme === "dark" ? "light" : "dark";
        UI = getTuiPalette(activeTheme);
        currentState.statusLine = `Theme: ${activeTheme}`;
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
var VERSION = "1.2.0";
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
var VALID_BRANCH_FILTERS = new Set([
  "all",
  "safe",
  "caution",
  "danger",
  "merged",
  "gone",
  "unmerged",
  "checked-out"
]);
var VALID_BRANCH_SORTS = new Set(["safety", "age", "repo", "name"]);
function parseCliArgs(argv) {
  const parsed = {
    command: "tui",
    branchAction: "tui",
    positionals: [],
    roots: [],
    excludes: [],
    noSize: false,
    json: false,
    force: false,
    dryRun: false,
    yes: false,
    onlySafe: false,
    pauseMs: 50
  };
  let commandSet = false;
  let branchActionSet = false;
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
      if (arg === "branches" || arg === "branch") {
        parsed.command = "branches";
        commandSet = true;
        continue;
      }
      if (arg === "help") {
        parsed.command = "help";
        return parsed;
      }
    } else if (parsed.command === "branches" && !branchActionSet && !arg.startsWith("-")) {
      if (arg === "tui" || arg === "scan" || arg === "clean") {
        parsed.branchAction = arg;
        branchActionSet = true;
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
      parsed.filter = val;
      i = next;
    } else if (arg === "--sort") {
      const [val, next] = takeValue(i, arg);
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
  if (parsed.command === "branches") {
    if (parsed.filter && !VALID_BRANCH_FILTERS.has(parsed.filter)) {
      throw new Error(`Invalid --filter "${parsed.filter}" for branches. Expected: ${Array.from(VALID_BRANCH_FILTERS).join(", ")}`);
    }
    if (parsed.sort && !VALID_BRANCH_SORTS.has(parsed.sort)) {
      throw new Error(`Invalid --sort "${parsed.sort}" for branches. Expected: ${Array.from(VALID_BRANCH_SORTS).join(", ")}`);
    }
  } else {
    if (parsed.filter && !VALID_FILTERS.has(parsed.filter)) {
      throw new Error(`Invalid --filter "${parsed.filter}". Expected: ${Array.from(VALID_FILTERS).join(", ")}`);
    }
    if (parsed.sort && !VALID_SORTS.has(parsed.sort)) {
      throw new Error(`Invalid --sort "${parsed.sort}". Expected: ${Array.from(VALID_SORTS).join(", ")}`);
    }
  }
  return parsed;
}
function printHelp() {
  console.log(`wtsweep v${VERSION} — Scan, inspect, and safely clean hidden git worktrees & local branches

Usage:
  wtsweep [tui] [options]                Launch interactive TUI (default in TTY)
  wtsweep scan [options]                 Scan and print discovered worktrees
  wtsweep clean [options]                Clean matching worktrees non-interactively
  wtsweep branches [tui|scan|clean]      Manage & clean local git branches across repos
  wtsweep config <action>                Manage ~/.config/wtsweep/config.json

Options:
  -r, --root <dir>                 Scan root directory (repeatable; overrides defaults)
  -x, --exclude <name-or-path>     Extra directory name or path prefix to skip (repeatable)
      --max-depth <n>              Max directory traversal depth (default: 12)
      --no-size                    Skip disk usage estimation for faster scans
      --filter <mode>              Worktrees: all | safe | caution | danger | dirty | prunable | orphan
                                   Branches:  all | safe | caution | danger | merged | gone | unmerged | checked-out
      --sort <field>               Worktrees: safety | size | age | repo | path
                                   Branches:  safety | age | repo | name
      --theme <mode>               auto | dark | light (default: auto)
  -m, --match <text>               Case-insensitive substring match on path/repo/branch
      --older-than <duration>      Only include items older than e.g. 12h, 7d, 2w
      --only-safe                  Alias for --filter safe
      --trash                      Move removed directories to OS Trash (O(1) on same disk)
      --delete-branches            Delete merged local branches after worktree cleanup (git branch -d)
  -f, --force                      Allow deleting dirty/locked worktrees or unmerged/protected branches
  -n, --dry-run                    Preview cleanup without modifying disk/refs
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
  const mode = args.onlySafe ? "safe" : args.filter ?? "all";
  const sort = args.sort ?? "safety";
  const filtered = filterRecords(inspected, {
    mode,
    query: args.match,
    olderThanMs
  });
  return sortRecords(filtered, sort);
}
async function runBranchScan(args) {
  const config = loadConfig();
  const roots = resolveEffectiveRoots(args.roots, config);
  const excludes = [...config.excludes, ...args.excludes];
  const maxDepth = args.maxDepth ?? config.maxDepth;
  const repos = await discoverRepositories({
    roots,
    excludes,
    maxDepth,
    concurrency: config.scanConcurrency
  });
  const inspected = await inspectBranches(repos, {
    concurrency: config.scanConcurrency
  });
  let olderThanMs = null;
  if (args.olderThan) {
    olderThanMs = parseDurationMs(args.olderThan);
    if (olderThanMs === null) {
      throw new Error(`Invalid duration "${args.olderThan}". Example: 12h, 7d, 2w`);
    }
  }
  const mode = args.onlySafe ? "safe" : args.filter ?? "all";
  const sort = args.sort ?? "safety";
  const filtered = filterBranches(inspected, {
    mode,
    query: args.match,
    olderThanMs
  });
  return sortBranches(filtered, sort);
}
function resolveThemeHint(args, config) {
  return args.theme === "dark" || args.theme === "light" ? args.theme : config.theme === "dark" || config.theme === "light" ? config.theme : undefined;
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
      const abs = path7.resolve(expandHome(target));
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
      const abs = path7.resolve(expandHome(target));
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
    if (args.command === "branches") {
      if (args.branchAction === "tui" && process.stdin.isTTY && process.stdout.isTTY && !args.json) {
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
          theme: args.theme ?? config.theme,
          initialMode: "branches"
        });
        return;
      }
      if (args.branchAction === "scan" || args.branchAction === "tui" && (!process.stdout.isTTY || args.json)) {
        const records = await runBranchScan(args);
        if (args.json) {
          console.log(JSON.stringify(records, null, 2));
        } else {
          console.log(formatBranchTable(records, resolveThemeHint(args, config)));
        }
        return;
      }
      if (args.branchAction === "clean") {
        const targets = await runBranchScan(args);
        if (targets.length === 0) {
          if (args.json) {
            console.log(JSON.stringify({ deletedCount: 0, skippedCount: 0, failedCount: 0, results: [] }, null, 2));
          } else {
            console.log("No matching local branches to clean.");
          }
          return;
        }
        if (!args.dryRun && !args.yes) {
          console.log(formatBranchTable(targets, resolveThemeHint(args, config)));
          console.error("\nRefusing to delete without --yes (or pass --dry-run to preview, or run `wtsweep branches` without arguments for interactive TUI).");
          process.exitCode = 2;
          return;
        }
        const summary = await cleanBranches(targets, {
          force: args.force,
          dryRun: args.dryRun,
          pauseBetweenMs: args.pauseMs,
          onProgress: args.json ? undefined : (ev) => {
            if (ev.type === "finish") {
              const r = ev.result;
              const extra = r.message ? ` (${r.message})` : "";
              console.log(`[${ev.index}/${ev.total}] ${r.status.toUpperCase()} ${r.record.repoName}:${r.record.name} via ${r.method}${extra}`);
            }
          }
        });
        if (args.json) {
          console.log(JSON.stringify(summary, null, 2));
        } else {
          console.log(`
Summary: ${args.dryRun ? "would delete" : "deleted"} ${summary.deletedCount}, skipped ${summary.skippedCount}, failed ${summary.failedCount}`);
        }
        if (summary.failedCount > 0) {
          process.exitCode = 1;
        }
        return;
      }
    }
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
        console.log(formatTable(records, resolveThemeHint(args, config)));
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
