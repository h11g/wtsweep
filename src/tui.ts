import readline from "node:readline";
import { cleanWorktrees } from "./cleaner.js";
import { discoverWorktrees } from "./discovery.js";
import {
  formatBytes,
  formatRelativeTime,
  padLeft,
  padRight,
  shortenHome,
  statusSummary,
  truncate,
  truncateMiddle,
} from "./format.js";
import { computeSizesInBackground, inspectWorktrees } from "./inspector.js";
import { filterRecords, sortRecords, type FilterMode, type SortField } from "./safety.js";
import { getTuiPalette, resolveTerminalTheme, type ResolvedTheme } from "./theme.js";
import type { CleanItemResult, CleanSummary, ThemeMode, WorktreeRecord, WtsweepConfig } from "./types.js";

const FILTER_ORDER: FilterMode[] = ["all", "safe", "caution", "danger", "dirty", "prunable", "orphan"];
const SORT_ORDER: SortField[] = ["safety", "size", "age", "repo", "path"];
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface TuiOptions {
  roots: string[];
  excludes: string[];
  config: WtsweepConfig;
  initialTrash: boolean;
  initialDeleteBranches: boolean;
  computeSize: boolean;
  theme: ThemeMode;
}

type UiScreen = "loading" | "list" | "search" | "confirm" | "cleaning" | "summary";

export async function runTui(options: TuiOptions): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Interactive TUI requires a TTY terminal. Use `wtsweep scan` or `wtsweep clean` in scripts.");
  }

  let activeTheme: ResolvedTheme = await resolveTerminalTheme(options.theme);
  let UI = getTuiPalette(activeTheme);

  let screen: UiScreen = "loading";
  let allRecords: WorktreeRecord[] = [];
  let visibleRecords: WorktreeRecord[] = [];
  const selectedIds = new Set<string>();
  let cursor = 0;
  let scrollOffset = 0;
  let spinnerTick = 0;

  let filterMode: FilterMode = "all";
  let sortField: SortField = "safety";
  let searchQuery = "";
  let searchDraft = "";
  let trashMode = options.initialTrash;
  let deleteBranches = options.initialDeleteBranches;
  let confirmInput = "";
  let statusLine = "Initializing scan...";
  let sizingProgress = { completed: 0, total: 0, active: false };
  let cleanProgress = { index: 0, total: 0, currentPath: "" };
  let cleanResults: CleanItemResult[] = [];
  let cleanSummary: CleanSummary | null = null;

  let scanAbort: AbortController | null = null;
  let sizeAbort: AbortController | null = null;
  let cleanAbort: AbortController | null = null;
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
    const filtered = filterRecords(allRecords, { mode: filterMode, query: searchQuery });
    visibleRecords = sortRecords(filtered, sortField);
    if (visibleRecords.length === 0) {
      cursor = 0;
      scrollOffset = 0;
    } else {
      cursor = Math.max(0, Math.min(cursor, visibleRecords.length - 1));
    }
  };

  const requestRender = () => {
    if (closed || renderQueued) return;
    renderQueued = true;
    queueMicrotask(() => {
      renderQueued = false;
      if (!closed) render();
    });
  };

  const startScan = async () => {
    scanAbort?.abort();
    sizeAbort?.abort();
    scanAbort = new AbortController();
    sizeAbort = new AbortController();

    screen = "loading";
    allRecords = [];
    visibleRecords = [];
    selectedIds.clear();
    cursor = 0;
    scrollOffset = 0;
    sizingProgress = { completed: 0, total: 0, active: false };
    statusLine = "Scanning directories for git worktrees...";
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
            statusLine = `Dirs scanned: ${ev.dirsScanned} │ Found: ${ev.foundCount} │ ${truncateMiddle(shortenHome(ev.currentDir), 48)}`;
            requestRender();
          }
        },
      });

      if (scanAbort.signal.aborted) return;
      statusLine = `Inspecting ${discovered.length} worktree(s)...`;
      requestRender();

      allRecords = await inspectWorktrees(discovered, {
        concurrency: options.config.scanConcurrency,
        signal: scanAbort.signal,
        onProgress: (ev) => {
          if (ev.phase === "inspecting") {
            statusLine = `Inspecting git status (${ev.completed}/${ev.total}): ${truncateMiddle(shortenHome(ev.currentPath), 48)}`;
            requestRender();
          }
        },
      });

      if (scanAbort.signal.aborted) return;
      refreshVisible();
      screen = "list";
      statusLine = `Scan complete`;
      requestRender();

      if (options.computeSize && allRecords.some((r) => r.kind !== "prunable")) {
        const sizeTargets = allRecords.filter((r) => r.kind !== "prunable");
        sizingProgress = { completed: 0, total: sizeTargets.length, active: true };
        requestRender();

        void computeSizesInBackground(allRecords, {
          concurrency: options.config.sizeConcurrency,
          signal: sizeAbort.signal,
          onUpdate: (_rec, completed, total) => {
            sizingProgress = { completed, total, active: completed < total };
            if (sortField === "size") refreshVisible();
            requestRender();
          },
        }).then(() => {
          sizingProgress.active = false;
          if (sortField === "size") refreshVisible();
          requestRender();
        });
      }
    } catch (err) {
      if (!scanAbort.signal.aborted) {
        screen = "list";
        statusLine = `Scan error: ${err instanceof Error ? err.message : String(err)}`;
        requestRender();
      }
    }
  };

  const getSelectedRecords = (): WorktreeRecord[] =>
    allRecords.filter((r) => selectedIds.has(r.id));

  const startClean = async (forceDanger: boolean) => {
    sizeAbort?.abort();
    cleanAbort = new AbortController();
    const targets = getSelectedRecords();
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
      },
    });

    screen = "summary";
    requestRender();
  };

  const cleanupTerminal = () => {
    if (closed) return;
    closed = true;
    clearInterval(spinnerTimer);
    scanAbort?.abort();
    sizeAbort?.abort();
    cleanAbort?.abort();
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // ignore
      }
      process.stdin.pause();
    }
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  };

  const render = () => {
    const cols = Math.max(64, process.stdout.columns || 100);
    const rows = Math.max(18, process.stdout.rows || 30);
    const frameLines: string[] = [];

    const selected = getSelectedRecords();
    const selectedBytes = selected.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
    const totalBytes = allRecords.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
    const safeCount = allRecords.filter((r) => r.safety === "safe").length;
    const warnCount = allRecords.filter((r) => r.safety === "caution").length;
    const riskCount = allRecords.filter((r) => r.safety === "danger").length;

    const pushLine = (line: string, bgSeq?: string) => {
      frameLines.push(fitAnsiLine(line, cols, bgSeq));
    };

    // Row 1: Brand + active toggles + selection tally
    const brand = `${UI.bold}${UI.fgAccent}wtsweep${UI.reset} ${UI.fgMuted}git worktree cleaner${UI.reset}`;
    const modePills = [
      `Selected ${UI.bold}${UI.fgAccent}${selected.length}${UI.reset} ${UI.fgMuted}(${formatBytes(selectedBytes)})${UI.reset}`,
      `Trash ${trashMode ? `${UI.fgSafe}ON${UI.reset}` : `${UI.fgMuted}OFF${UI.reset}`}`,
      `DelBranch ${deleteBranches ? `${UI.fgSafe}ON${UI.reset}` : `${UI.fgMuted}OFF${UI.reset}`}`,
      `Filter ${UI.fgWarn}${filterMode}${UI.reset}`,
      `Sort ${UI.fgWarn}${sortField}${UI.reset}`,
      `Theme ${UI.fgMuted}${activeTheme}${UI.reset}`,
    ].join(` ${UI.fgRule}│${UI.reset} `);
    pushLine(`${brand}   ${modePills}`);

    // Row 2: Live summary / search / sizing progress
    if (screen === "loading") {
      pushLine(`${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${statusLine}`);
    } else if (searchQuery) {
      pushLine(
        `${UI.fgSearch}Search:${UI.reset} "${searchQuery}" ${UI.fgMuted}(${visibleRecords.length}/${allRecords.length} shown · / edit · Esc clear)${UI.reset}`,
      );
    } else {
      const counts = `${allRecords.length} worktrees (${UI.fgSafe}${safeCount} safe${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgWarn}${warnCount} warn${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgRisk}${riskCount} risk${UI.reset})`;
      const sizePart = !options.computeSize
        ? `${UI.fgMuted}sizing skipped (--no-size)${UI.reset}`
        : sizingProgress.active
          ? `${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${UI.fgMuted}sizing ${sizingProgress.completed}/${sizingProgress.total}${UI.reset}`
          : `${UI.fgMuted}disk ${formatBytes(totalBytes)}${UI.reset}`;
      const msgPart = statusLine && statusLine !== "Scan complete" ? ` ${UI.fgRule}│${UI.reset} ${UI.fgAccent}${statusLine}${UI.reset}` : "";
      pushLine(`${counts} ${UI.fgRule}│${UI.reset} ${sizePart}${msgPart}`);
    }

    // Row 3: Hairline rule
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

    if (screen === "cleaning" || screen === "summary") {
      pushLine("");
      if (screen === "cleaning") {
        pushLine(
          `  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} Cleaning sequentially (${cleanProgress.index}/${cleanProgress.total})${UI.reset}`,
        );
        pushLine(`  ${UI.fgMuted}${truncateMiddle(shortenHome(cleanProgress.currentPath), cols - 4)}${UI.reset}`);
      } else if (cleanSummary) {
        pushLine(
          `  ${UI.fgSafe}✓ Done${UI.reset}  Removed/Pruned: ${UI.bold}${cleanSummary.removedCount}${UI.reset}  │  Skipped: ${cleanSummary.skippedCount}  │  Failed: ${cleanSummary.failedCount}  │  Freed: ${UI.bold}${formatBytes(cleanSummary.freedBytes)}${UI.reset}`,
        );
        if (cleanSummary.branchesDeleted.length > 0) {
          pushLine(`  ${UI.fgMuted}Deleted merged branches: ${cleanSummary.branchesDeleted.join(", ")}${UI.reset}`);
        }
      }
      pushLine("");
      const maxLogRows = Math.max(4, rows - frameLines.length - 3);
      const recent = cleanResults.slice(-maxLogRows);
      for (const item of recent) {
        const icon =
          item.status === "failed"
            ? `${UI.fgRisk}✕${UI.reset}`
            : item.status === "skipped"
              ? `${UI.fgWarn}↷${UI.reset}`
              : `${UI.fgSafe}✓${UI.reset}`;
        const detail = item.message ? ` ${UI.fgMuted}(${truncate(item.message, 32)})${UI.reset}` : "";
        pushLine(
          `  ${icon} ${padRight(item.status, 8)} ${truncateMiddle(shortenHome(item.record.path), Math.max(20, cols - 48))}${detail}`,
        );
      }
      if (screen === "summary") {
        while (frameLines.length < rows - 2) pushLine("");
        pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
        pushLine(`  ${UI.bold}[r / Enter]${UI.reset} Rescan   ${UI.bold}[q]${UI.reset} Quit`);
      }
      flushFrame(frameLines, rows, cols);
      return;
    }

    if (screen === "confirm") {
      const dangerItems = selected.filter((r) => r.dirty || r.locked);
      pushLine("");
      pushLine(`  ${UI.bold}${UI.fgStrong}Confirm Cleanup${UI.reset}`);
      pushLine(
        `  Targets: ${UI.bold}${selected.length}${UI.reset} worktree(s)  │  Estimated space: ${UI.bold}${formatBytes(selectedBytes)}${UI.reset}`,
      );
      pushLine(
        `  Action:  ${trashMode ? `${UI.fgSafe}Move to OS Trash + prune${UI.reset}` : `${UI.fgRisk}Permanent Delete${UI.reset}`}${deleteBranches ? ` ${UI.fgMuted}+ delete merged branches${UI.reset}` : ""}`,
      );
      pushLine("");
      const maxPreviewItems = Math.max(3, rows - 13);
      for (const item of selected.slice(0, maxPreviewItems)) {
        const tag =
          item.safety === "danger"
            ? `${UI.fgRisk}▲ risk${UI.reset}`
            : item.safety === "caution"
              ? `${UI.fgWarn}◐ warn${UI.reset}`
              : `${UI.fgSafe}● safe${UI.reset}`;
        pushLine(
          `    ${tag}  ${truncateMiddle(shortenHome(item.path), Math.max(20, cols - 42))} ${UI.fgMuted}(${item.safetyReasons.join(", ")})${UI.reset}`,
        );
      }
      if (selected.length > maxPreviewItems) {
        pushLine(`    ${UI.fgMuted}… and ${selected.length - maxPreviewItems} more${UI.reset}`);
      }
      while (frameLines.length < rows - 4) pushLine("");
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      if (dangerItems.length > 0) {
        pushLine(
          `  ${UI.fgRisk}${UI.bold}WARNING:${UI.reset} ${dangerItems.length} item(s) have uncommitted changes or are locked.`,
        );
        pushLine(`  Type ${UI.bold}FORCE${UI.reset} + Enter to proceed, or Esc to cancel: ${confirmInput}_`);
      } else {
        pushLine(`  Press ${UI.bold}[y / Enter]${UI.reset} to confirm, or ${UI.bold}[n / Esc]${UI.reset} to cancel.`);
        pushLine("");
      }
      flushFrame(frameLines, rows, cols);
      return;
    }

    // List view:
    // Top chrome = 3 lines (header, summary, rule) + 1 column header = 4 lines
    // Bottom inspector + footer = 1 rule + 4 inspector lines + 1 rule + 1 help line = 7 lines
    const topChromeLines = 4;
    const bottomChromeLines = 7;
    const listHeight = Math.max(4, rows - topChromeLines - bottomChromeLines);

    // Column widths
    const repoW = cols >= 110 ? 18 : 15;
    const branchW = cols >= 120 ? 22 : 16;
    const stateW = 19;
    const ageW = 7;
    const sizeW = 8;
    // Prefix: "┃ [●] ● safe " -> 2 + 3 + 1 + 6 + 1 = 13 chars
    const prefixW = 13;
    const gapsW = 5; // single space between repo, branch, state, age, size, path
    const pathW = Math.max(14, cols - prefixW - repoW - branchW - stateW - ageW - sizeW - gapsW);

    // Row 4: Column Header
    pushLine(
      `  ${UI.fgMuted}SEL RISK   ${padRight("REPO", repoW)} ${padRight("BRANCH", branchW)} ${padRight("STATE", stateW)} ${padRight("AGE", ageW)} ${padLeft("SIZE", sizeW)} PATH${UI.reset}`,
    );

    if (cursor < scrollOffset) scrollOffset = cursor;
    if (cursor >= scrollOffset + listHeight) scrollOffset = cursor - listHeight + 1;

    if (visibleRecords.length === 0) {
      pushLine("");
      pushLine(`  ${UI.fgMuted}No worktrees match the current filter.${UI.reset}`);
      for (let i = 2; i < listHeight; i++) pushLine("");
    } else {
      for (let rowIdx = 0; rowIdx < listHeight; rowIdx++) {
        const idx = scrollOffset + rowIdx;
        if (idx >= visibleRecords.length) {
          pushLine("");
          continue;
        }
        const rec = visibleRecords[idx];
        const isCursor = idx === cursor;
        const isSelected = selectedIds.has(rec.id);

        const cursorBar = isCursor ? `${UI.fgAccent}┃${UI.reset}` : " ";
        const checkbox = isSelected ? `${UI.fgAccent}[●]${UI.reset}` : `${UI.fgMuted}[ ]${UI.reset}`;

        const riskBadge =
          rec.safety === "safe"
            ? `${UI.fgSafe}● safe${UI.reset}`
            : rec.safety === "caution"
              ? `${UI.fgWarn}◐ warn${UI.reset}`
              : `${UI.fgRisk}▲ risk${UI.reset}`;

        const repoCol = padRight(truncate(rec.mainRepoName, repoW), repoW);
        const branchRaw = rec.branch ?? (rec.headSha ? `@${rec.headSha}` : "-");
        const branchCol = padRight(truncate(branchRaw, branchW), branchW);
        const stateCol = padRight(truncate(statusSummary(rec), stateW), stateW);
        const ageCol = padRight(formatRelativeTime(rec.lastActiveMs), ageW);
        const sizeStr =
          rec.kind === "prunable"
            ? "0 B"
            : !options.computeSize && rec.sizeBytes === null
              ? "-"
              : formatBytes(rec.sizeBytes);
        const sizeCol = padLeft(sizeStr, sizeW);

        const hintTag = rec.sourceHint ? ` [${rec.sourceHint}]` : "";
        const shortPath = shortenHome(rec.path);
        const pathBudget = Math.max(8, pathW - hintTag.length);
        const pathDisplay = `${truncateMiddle(shortPath, pathBudget)}${hintTag ? `${UI.fgMuted}${hintTag}${UI.reset}` : ""}`;

        const line = `${cursorBar} ${checkbox} ${riskBadge} ${isCursor ? UI.fgStrong : UI.fgText}${repoCol} ${branchCol} ${UI.fgMuted}${stateCol}${UI.reset} ${isCursor ? UI.fgStrong : UI.fgText}${ageCol} ${sizeCol} ${pathDisplay}`;
        pushLine(line, isCursor ? UI.bgCursor : undefined);
      }
    }

    // Bottom Inspector panel
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
    const current = visibleRecords[cursor];
    if (current) {
      const pos = `${cursor + 1}/${visibleRecords.length}`;
      const tierText =
        current.safety === "safe"
          ? `${UI.fgSafe}● safe${UI.reset}`
          : current.safety === "caution"
            ? `${UI.fgWarn}◐ warn${UI.reset}`
            : `${UI.fgRisk}▲ risk${UI.reset}`;
      pushLine(
        `  ${UI.bold}${UI.fgAccent}Inspector${UI.reset} ${UI.fgMuted}[${pos}]${UI.reset}  ${tierText} ${UI.fgMuted}· ${current.safetyReasons.join(", ")}${UI.reset}`,
      );
      pushLine(
        `  ${UI.fgMuted}Path  ${UI.reset} ${truncateMiddle(current.path, cols - 10)}`,
      );
      pushLine(
        `  ${UI.fgMuted}Repo  ${UI.reset} ${truncateMiddle(shortenHome(current.mainRepoPath ?? "<missing>"), Math.floor(cols * 0.42))}  ${UI.fgMuted}Branch${UI.reset} ${truncate(current.branch ?? "(detached)", 24)}${current.headSha ? ` (${current.headSha})` : ""}  ${UI.fgMuted}Kind${UI.reset} ${current.kind}`,
      );
      pushLine(
        `  ${UI.fgMuted}Commit${UI.reset} ${truncate(current.lastCommitSubject ?? "-", Math.floor(cols * 0.42))}  ${UI.fgMuted}Gitdir${UI.reset} ${truncateMiddle(shortenHome(current.gitdir ?? "-"), Math.max(16, Math.floor(cols * 0.35)))}`,
      );
    } else {
      pushLine(`  ${UI.fgMuted}No worktree selected.${UI.reset}`);
      pushLine("");
      pushLine("");
      pushLine("");
    }
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);

    if (screen === "search") {
      pushLine(
        `  ${UI.fgSearch}Search:${UI.reset} ${searchDraft}_  ${UI.fgMuted}(Enter apply · Esc cancel)${UI.reset}`,
      );
    } else {
      const help =
        "↑↓/jk Move · Space Sel · a Safe · A Clr · f Flt · s Sort · / Find · t Trash · b Br · c Theme · r Scan · ↵ Clean · q Quit";
      pushLine(`  ${UI.fgMuted}${help}${UI.reset}`);
    }

    flushFrame(frameLines, rows, cols);
  };

  return new Promise<void>((resolveDone) => {
    const exitTui = () => {
      cleanupTerminal();
      process.stdout.off("resize", requestRender);
      process.stdin.off("keypress", onKeypress);
      resolveDone();
    };

    const onKeypress = (str: string, key: readline.Key) => {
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

      if (screen === "summary") {
        if (str === "q" || key.name === "escape") {
          exitTui();
        } else if (str === "r" || key.name === "return") {
          void startScan();
        }
        return;
      }

      if (screen === "search") {
        if (key.name === "escape") {
          screen = "list";
          requestRender();
        } else if (key.name === "return") {
          searchQuery = searchDraft.trim();
          screen = "list";
          refreshVisible();
          requestRender();
        } else if (key.name === "backspace") {
          searchDraft = searchDraft.slice(0, -1);
          requestRender();
        } else if (str && !key.ctrl && !key.meta && str >= " ") {
          searchDraft += str;
          requestRender();
        }
        return;
      }

      if (screen === "confirm") {
        const selected = getSelectedRecords();
        const hasDanger = selected.some((r) => r.dirty || r.locked);
        if (key.name === "escape") {
          confirmInput = "";
          screen = "list";
          requestRender();
          return;
        }
        if (hasDanger) {
          if (key.name === "return") {
            if (confirmInput.trim() === "FORCE") {
              confirmInput = "";
              void startClean(true);
            } else {
              confirmInput = "";
              screen = "list";
              statusLine = "Cancelled: confirmation did not match FORCE.";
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
          if (str === "y" || str === "Y" || key.name === "return") {
            void startClean(false);
          } else if (str === "n" || str === "N") {
            screen = "list";
            requestRender();
          }
        }
        return;
      }

      // List mode
      if (str === "q") {
        exitTui();
        return;
      }
      if (key.name === "escape") {
        if (searchQuery) {
          searchQuery = "";
          refreshVisible();
          requestRender();
        }
        return;
      }
      if (key.name === "up" || str === "k") {
        if (visibleRecords.length > 0) {
          cursor = Math.max(0, cursor - 1);
          requestRender();
        }
        return;
      }
      if (key.name === "down" || str === "j") {
        if (visibleRecords.length > 0) {
          cursor = Math.min(visibleRecords.length - 1, cursor + 1);
          requestRender();
        }
        return;
      }
      if (key.name === "pageup") {
        cursor = Math.max(0, cursor - 10);
        requestRender();
        return;
      }
      if (key.name === "pagedown") {
        cursor = Math.min(Math.max(0, visibleRecords.length - 1), cursor + 10);
        requestRender();
        return;
      }
      if (str === " ") {
        const current = visibleRecords[cursor];
        if (current) {
          if (selectedIds.has(current.id)) selectedIds.delete(current.id);
          else selectedIds.add(current.id);
          if (cursor < visibleRecords.length - 1) cursor++;
          requestRender();
        }
        return;
      }
      if (str === "a") {
        let added = 0;
        for (const rec of visibleRecords) {
          if (rec.safety === "safe" && !selectedIds.has(rec.id)) {
            selectedIds.add(rec.id);
            added++;
          }
        }
        statusLine =
          added > 0
            ? `Selected ${added} safe worktree(s)`
            : "No additional safe worktrees in current view";
        requestRender();
        return;
      }
      if (str === "A") {
        selectedIds.clear();
        statusLine = "Cleared selection";
        requestRender();
        return;
      }
      if (str === "f") {
        const nextIdx = (FILTER_ORDER.indexOf(filterMode) + 1) % FILTER_ORDER.length;
        filterMode = FILTER_ORDER[nextIdx];
        refreshVisible();
        requestRender();
        return;
      }
      if (str === "s") {
        const nextIdx = (SORT_ORDER.indexOf(sortField) + 1) % SORT_ORDER.length;
        sortField = SORT_ORDER[nextIdx];
        refreshVisible();
        requestRender();
        return;
      }
      if (str === "/") {
        searchDraft = searchQuery;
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
        statusLine = `Theme: ${activeTheme}`;
        requestRender();
        return;
      }
      if (str === "r") {
        void startScan();
        return;
      }
      if (key.name === "return" || str === "d") {
        if (selectedIds.size === 0) {
          statusLine = "Nothing selected (Space to select, a to select safe)";
          requestRender();
          return;
        }
        confirmInput = "";
        screen = "confirm";
        requestRender();
      }
    };

    process.stdout.write("\x1b[?1049h\x1b[?25l");
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();

    process.stdin.on("keypress", onKeypress);
    process.stdout.on("resize", requestRender);
    process.once("SIGINT", exitTui);
    process.once("SIGTERM", exitTui);

    void startScan();
  });
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faf6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/**
 * Truncates an ANSI-styled string strictly to `maxCols` visible terminal columns.
 * If `bgSeq` is provided, maintains that background color across the entire row
 * (even after inner `\x1b[0m` resets) and pads trailing space to `maxCols`.
 */
export function fitAnsiLine(str: string, maxCols: number, bgSeq?: string): string {
  if (maxCols <= 0) return "";
  let visible = 0;
  let i = 0;
  let result = bgSeq ?? "";

  while (i < str.length) {
    if (str.charCodeAt(i) === 0x1b && str[i + 1] === "[") {
      const end = str.indexOf("m", i);
      if (end !== -1) {
        const code = str.slice(i, end + 1);
        result += code;
        if (bgSeq && code === "\x1b[0m") {
          result += bgSeq;
        }
        i = end + 1;
        continue;
      }
    }
    const cp = str.codePointAt(i)!;
    const charLen = cp > 0xffff ? 2 : 1;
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
  return `${result}\x1b[0m`;
}

function flushFrame(lines: string[], rows: number, _cols: number): void {
  const padded = lines.slice(0, rows);
  while (padded.length < rows) {
    padded.push("");
  }
  // Clear to end-of-line per row and avoid trailing newline so terminal never scrolls
  const body = padded.map((line) => `${line}\x1b[K`).join("\r\n");
  process.stdout.write(`\x1b[H${body}`);
}
