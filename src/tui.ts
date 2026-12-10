import readline from "node:readline";
import {
  cleanBranches,
  filterBranches,
  inspectBranches,
  sortBranches,
  type BranchFilterMode,
  type BranchSortField,
} from "./branches.js";
import { cleanWorktrees } from "./cleaner.js";
import { discoverWorkspace } from "./discovery.js";
import {
  branchStatusSummary,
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
import type {
  BranchCleanItemResult,
  BranchCleanSummary,
  BranchRecord,
  CleanItemResult,
  CleanSummary,
  DiscoveredRepo,
  RawDiscoveredWorktree,
  SafetyTier,
  ThemeMode,
  WorktreeRecord,
  WtsweepConfig,
} from "./types.js";

const FILTER_ORDER: FilterMode[] = ["all", "safe", "caution", "danger", "dirty", "prunable", "orphan"];
const SORT_ORDER: SortField[] = ["safety", "size", "age", "repo", "path"];
const BRANCH_FILTER_ORDER: BranchFilterMode[] = [
  "all",
  "safe",
  "caution",
  "danger",
  "merged",
  "gone",
  "unmerged",
  "checked-out",
];
const BRANCH_SORT_ORDER: BranchSortField[] = ["safety", "age", "repo", "name"];
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export type TuiMode = "worktrees" | "branches";

export interface TuiOptions {
  roots: string[];
  excludes: string[];
  config: WtsweepConfig;
  initialTrash: boolean;
  initialDeleteBranches: boolean;
  computeSize: boolean;
  theme: ThemeMode;
  initialMode?: TuiMode;
}

type UiScreen = "loading" | "list" | "search" | "help" | "confirm" | "cleaning" | "summary";

export interface SelectableItem {
  id: string;
  safety: SafetyTier;
  mainRepoPath?: string | null;
  mainRepoName?: string;
  repoPath?: string;
  repoName?: string;
}

export interface SelectableListState<T extends SelectableItem> {
  allRecords: T[];
  visibleRecords: T[];
  selectedIds: Set<string>;
  cursor: number;
  scrollOffset: number;
  visualAnchor: number | null;
  searchQuery: string;
  statusLine: string;
}

export interface TuiListState extends SelectableListState<WorktreeRecord> {
  filterMode: FilterMode;
  sortField: SortField;
}

export interface TuiBranchListState extends SelectableListState<BranchRecord> {
  filterMode: BranchFilterMode;
  sortField: BranchSortField;
}

export function createListState(): TuiListState {
  return {
    allRecords: [],
    visibleRecords: [],
    selectedIds: new Set<string>(),
    cursor: 0,
    scrollOffset: 0,
    visualAnchor: null,
    filterMode: "all",
    sortField: "safety",
    searchQuery: "",
    statusLine: "Initializing scan...",
  };
}

export function createBranchListState(): TuiBranchListState {
  return {
    allRecords: [],
    visibleRecords: [],
    selectedIds: new Set<string>(),
    cursor: 0,
    scrollOffset: 0,
    visualAnchor: null,
    filterMode: "all",
    sortField: "safety",
    searchQuery: "",
    statusLine: "Initializing branch scan...",
  };
}

function clampListView<T extends SelectableItem>(state: SelectableListState<T>): void {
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

export function refreshVisibleState(state: TuiListState): void {
  const filtered = filterRecords(state.allRecords, { mode: state.filterMode, query: state.searchQuery });
  state.visibleRecords = sortRecords(filtered, state.sortField);
  clampListView(state);
}

export function refreshBranchVisibleState(state: TuiBranchListState): void {
  const filtered = filterBranches(state.allRecords, { mode: state.filterMode, query: state.searchQuery });
  state.visibleRecords = sortBranches(filtered, state.sortField);
  clampListView(state);
}

export function getVisualRangeBounds(
  anchor: number | null,
  cursor: number,
  length: number,
): { start: number; end: number } | null {
  if (anchor === null || length <= 0) return null;
  const clampedAnchor = Math.max(0, Math.min(anchor, length - 1));
  const clampedCursor = Math.max(0, Math.min(cursor, length - 1));
  return {
    start: Math.min(clampedAnchor, clampedCursor),
    end: Math.max(clampedAnchor, clampedCursor),
  };
}

/**
 * Commits the active visual range into `selectedIds` using a smart toggle:
 * if every item in the range is already selected, deselects the range; otherwise selects all of them.
 */
export function commitVisualRange<T extends SelectableItem>(
  state: SelectableListState<T>,
): { count: number; selected: boolean } {
  const bounds = getVisualRangeBounds(state.visualAnchor, state.cursor, state.visibleRecords.length);
  state.visualAnchor = null;
  if (!bounds) return { count: 0, selected: false };

  const range = state.visibleRecords.slice(bounds.start, bounds.end + 1);
  const allAlreadySelected = range.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of range) {
    if (allAlreadySelected) state.selectedIds.delete(rec.id);
    else state.selectedIds.add(rec.id);
  }
  return { count: range.length, selected: !allAlreadySelected };
}

/**
 * Selects the current row, moves the cursor one step in `delta`, and selects the destination row.
 * When visual range mode is active, simply extends/moves the cursor without mutating `selectedIds`.
 */
export function stepSelect<T extends SelectableItem>(
  state: SelectableListState<T>,
  delta: -1 | 1,
): void {
  const len = state.visibleRecords.length;
  if (len === 0) return;

  if (state.visualAnchor !== null) {
    state.cursor = Math.max(0, Math.min(len - 1, state.cursor + delta));
    return;
  }

  const current = state.visibleRecords[state.cursor];
  if (current) state.selectedIds.add(current.id);
  state.cursor = Math.max(0, Math.min(len - 1, state.cursor + delta));
  const next = state.visibleRecords[state.cursor];
  if (next) state.selectedIds.add(next.id);
}

export function selectSafeVisible<T extends SelectableItem>(
  state: SelectableListState<T>,
): number {
  let added = 0;
  for (const rec of state.visibleRecords) {
    if (rec.safety === "safe" && !state.selectedIds.has(rec.id)) {
      state.selectedIds.add(rec.id);
      added++;
    }
  }
  return added;
}

export function toggleAllVisible<T extends SelectableItem>(
  state: SelectableListState<T>,
): { count: number; selected: boolean } {
  state.visualAnchor = null;
  if (state.visibleRecords.length === 0) return { count: 0, selected: false };
  const allSelected = state.visibleRecords.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of state.visibleRecords) {
    if (allSelected) state.selectedIds.delete(rec.id);
    else state.selectedIds.add(rec.id);
  }
  return { count: state.visibleRecords.length, selected: !allSelected };
}

export function invertVisibleSelection<T extends SelectableItem>(
  state: SelectableListState<T>,
): number {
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

function getRepoKey(item: SelectableItem): string {
  return item.mainRepoPath ?? item.repoPath ?? item.mainRepoName ?? item.repoName ?? "";
}

function getRepoDisplayName(item: SelectableItem): string {
  return item.mainRepoName ?? item.repoName ?? "<unknown>";
}

export function toggleRepoVisible<T extends SelectableItem>(
  state: SelectableListState<T>,
): { repoName: string; count: number; selected: boolean } | null {
  const current = state.visibleRecords[state.cursor];
  if (!current) return null;

  state.visualAnchor = null;
  const repoKey = getRepoKey(current);
  const matching = state.visibleRecords.filter((rec) => getRepoKey(rec) === repoKey);
  const allSelected = matching.every((rec) => state.selectedIds.has(rec.id));
  for (const rec of matching) {
    if (allSelected) state.selectedIds.delete(rec.id);
    else state.selectedIds.add(rec.id);
  }
  return { repoName: getRepoDisplayName(current), count: matching.length, selected: !allSelected };
}

/**
 * Resolves the targets for a clean confirmation:
 * 1) Active visual range is added into `selectedIds` and cleaned together with any existing selection.
 * 2) Existing `selectedIds` if non-empty.
 * 3) Fallback to the single row under the cursor (`fromCursor: true`) without mutating `selectedIds`.
 */
export function resolveCleanTargets<T extends SelectableItem>(
  state: SelectableListState<T>,
): { targets: T[]; fromCursor: boolean } {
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
      fromCursor: false,
    };
  }

  const current = state.visibleRecords[state.cursor];
  if (current) {
    return { targets: [current], fromCursor: true };
  }

  return { targets: [], fromCursor: false };
}

export function pruneCleanedRecords(
  state: TuiListState,
  results: readonly CleanItemResult[],
): number {
  const removedIds = new Set<string>();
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

export function pruneCleanedBranches(
  state: TuiBranchListState,
  results: readonly BranchCleanItemResult[],
): number {
  const removedIds = new Set<string>();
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

export async function runTui(options: TuiOptions): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Interactive TUI requires a TTY terminal. Use `wtsweep scan` or `wtsweep clean` in scripts.");
  }

  let activeTheme: ResolvedTheme = await resolveTerminalTheme(options.theme);
  let UI = getTuiPalette(activeTheme);

  let mode: TuiMode = options.initialMode ?? "worktrees";
  let screen: UiScreen = "loading";
  const wtState = createListState();
  const brState = createBranchListState();
  let cachedWorktrees: RawDiscoveredWorktree[] = [];
  let cachedRepos: DiscoveredRepo[] = [];
  let wtLoaded = false;
  let brLoaded = false;
  let spinnerTick = 0;

  let searchDraft = "";
  let searchQueryBeforeEdit = "";
  let trashMode = options.initialTrash;
  let deleteBranches = options.initialDeleteBranches;
  let confirmMode: TuiMode = mode;
  let confirmWorktreeTargets: WorktreeRecord[] = [];
  let confirmBranchTargets: BranchRecord[] = [];
  let confirmFromCursor = false;
  let confirmInput = "";
  let sizingProgress = { completed: 0, total: 0, active: false };
  let cleanMode: TuiMode = mode;
  let cleanProgress = { index: 0, total: 0, currentPath: "" };
  let cleanResults: CleanItemResult[] = [];
  let cleanSummary: CleanSummary | null = null;
  let branchCleanProgress = { index: 0, total: 0, currentBranch: "" };
  let branchCleanResults: BranchCleanItemResult[] = [];
  let branchCleanSummary: BranchCleanSummary | null = null;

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

  const activeState = (): SelectableListState<SelectableItem> =>
    mode === "worktrees" ? wtState : brState;

  const refreshActiveVisible = () => {
    if (mode === "worktrees") {
      refreshVisibleState(wtState);
    } else {
      refreshBranchVisibleState(brState);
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

  const loadWorktrees = async (signal: AbortSignal) => {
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
      },
    });

    if (signal.aborted) return;
    wtLoaded = true;
    refreshVisibleState(wtState);
    screen = "list";
    wtState.statusLine = "Scan complete";
    requestRender();

    if (options.computeSize && wtState.allRecords.some((r) => r.kind !== "prunable")) {
      const sizeTargets = wtState.allRecords.filter((r) => r.kind !== "prunable");
      sizingProgress = { completed: 0, total: sizeTargets.length, active: true };
      requestRender();

      void computeSizesInBackground(wtState.allRecords, {
        concurrency: options.config.sizeConcurrency,
        signal: sizeAbort!.signal,
        onUpdate: (_rec, completed, total) => {
          sizingProgress = { completed, total, active: completed < total };
          if (wtState.sortField === "size" && wtState.visualAnchor === null) {
            refreshVisibleState(wtState);
          }
          requestRender();
        },
      }).then(() => {
        sizingProgress.active = false;
        if (wtState.sortField === "size" && wtState.visualAnchor === null) {
          refreshVisibleState(wtState);
        }
        requestRender();
      });
    }
  };

  const loadBranches = async (signal: AbortSignal) => {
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
      },
    });

    if (signal.aborted) return;
    brLoaded = true;
    refreshBranchVisibleState(brState);
    screen = "list";
    brState.statusLine = "Scan complete";
    requestRender();
  };

  const startScan = async () => {
    scanAbort?.abort();
    sizeAbort?.abort();
    scanAbort = new AbortController();
    sizeAbort = new AbortController();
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
    activeState().statusLine =
      mode === "branches"
        ? "Scanning directories for git repositories..."
        : "Scanning directories for git worktrees...";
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
        },
      });

      if (signal.aborted) return;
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

  const switchMode = async (nextMode: TuiMode) => {
    if (mode === nextMode) return;
    mode = nextMode;
    const loaded = mode === "worktrees" ? wtLoaded : brLoaded;
    if (loaded) {
      requestRender();
      return;
    }
    scanAbort?.abort();
    scanAbort = new AbortController();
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

  const getSelectedWorktrees = (): WorktreeRecord[] =>
    wtState.allRecords.filter((r) => wtState.selectedIds.has(r.id));

  const getSelectedBranches = (): BranchRecord[] =>
    brState.allRecords.filter((r) => brState.selectedIds.has(r.id));

  const startWorktreeClean = async (targets: WorktreeRecord[], forceDanger: boolean) => {
    sizeAbort?.abort();
    cleanAbort = new AbortController();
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
      },
    });

    if (cleanSummary.removedCount > 0) {
      brLoaded = false;
    }
    screen = "summary";
    requestRender();
  };

  const startBranchClean = async (targets: BranchRecord[], forceDanger: boolean) => {
    cleanAbort = new AbortController();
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
            currentBranch: `${ev.record.repoName}: ${ev.record.name}`,
          };
        } else {
          branchCleanResults.push(ev.result);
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
    const currentState = activeState();

    const pushLine = (line: string, bgSeq?: string) => {
      frameLines.push(fitAnsiLine(line, cols, bgSeq));
    };

    // Row 1: Brand + mode tabs + active toggles + selection tally
    const wtTab =
      mode === "worktrees"
        ? `${UI.bold}${UI.fgAccent}[Worktrees]${UI.reset}`
        : `${UI.fgMuted}Worktrees${UI.reset}`;
    const brTab =
      mode === "branches"
        ? `${UI.bold}${UI.fgAccent}[Branches]${UI.reset}`
        : `${UI.fgMuted}Branches${UI.reset}`;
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
        `Theme ${UI.fgMuted}${activeTheme}${UI.reset}`,
      ].join(` ${UI.fgRule}│${UI.reset} `);
      pushLine(`${brand}   ${modePills}`);
    } else {
      const selected = getSelectedBranches();
      const modePills = [
        `Selected ${UI.bold}${UI.fgAccent}${selected.length}${UI.reset}`,
        `Filter ${UI.fgWarn}${brState.filterMode}${UI.reset}`,
        `Sort ${UI.fgWarn}${brState.sortField}${UI.reset}`,
        `Theme ${UI.fgMuted}${activeTheme}${UI.reset}`,
      ].join(` ${UI.fgRule}│${UI.reset} `);
      pushLine(`${brand}   ${modePills}`);
    }

    // Row 2: Live summary / search / sizing progress
    if (screen === "loading") {
      pushLine(`${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${currentState.statusLine}`);
    } else if (screen === "search") {
      pushLine(
        `${UI.fgSearch}Search (live):${UI.reset} "${searchDraft}" ${UI.fgMuted}(${currentState.visibleRecords.length}/${currentState.allRecords.length} match · Enter apply · Esc cancel)${UI.reset}`,
      );
    } else if (currentState.searchQuery) {
      pushLine(
        `${UI.fgSearch}Search:${UI.reset} "${currentState.searchQuery}" ${UI.fgMuted}(${currentState.visibleRecords.length}/${currentState.allRecords.length} shown · / edit · Esc clear)${UI.reset}`,
      );
    } else if (mode === "worktrees") {
      const totalBytes = wtState.allRecords.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0);
      const safeCount = wtState.allRecords.filter((r) => r.safety === "safe").length;
      const warnCount = wtState.allRecords.filter((r) => r.safety === "caution").length;
      const riskCount = wtState.allRecords.filter((r) => r.safety === "danger").length;
      const counts = `${wtState.allRecords.length} worktrees (${UI.fgSafe}${safeCount} safe${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgWarn}${warnCount} warn${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgRisk}${riskCount} risk${UI.reset})`;
      const sizePart = !options.computeSize
        ? `${UI.fgMuted}sizing skipped (--no-size)${UI.reset}`
        : sizingProgress.active
          ? `${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]}${UI.reset} ${UI.fgMuted}sizing ${sizingProgress.completed}/${sizingProgress.total}${UI.reset}`
          : `${UI.fgMuted}disk ${formatBytes(totalBytes)}${UI.reset}`;
      const msgPart =
        wtState.statusLine && wtState.statusLine !== "Scan complete"
          ? ` ${UI.fgRule}│${UI.reset} ${UI.fgAccent}${wtState.statusLine}${UI.reset}`
          : "";
      pushLine(`${counts} ${UI.fgRule}│${UI.reset} ${sizePart}${msgPart}`);
    } else {
      const safeCount = brState.allRecords.filter((r) => r.safety === "safe").length;
      const warnCount = brState.allRecords.filter((r) => r.safety === "caution").length;
      const riskCount = brState.allRecords.filter((r) => r.safety === "danger").length;
      const repoCount = new Set(brState.allRecords.map((r) => r.repoPath)).size;
      const counts = `${brState.allRecords.length} branches (${UI.fgSafe}${safeCount} safe${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgWarn}${warnCount} warn${UI.reset} ${UI.fgMuted}·${UI.reset} ${UI.fgRisk}${riskCount} risk${UI.reset})`;
      const repoPart = `${UI.fgMuted}${repoCount} repo(s)${UI.reset}`;
      const msgPart =
        brState.statusLine && brState.statusLine !== "Scan complete"
          ? ` ${UI.fgRule}│${UI.reset} ${UI.fgAccent}${brState.statusLine}${UI.reset}`
          : "";
      pushLine(`${counts} ${UI.fgRule}│${UI.reset} ${repoPart}${msgPart}`);
    }

    // Row 3: Hairline rule
    pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);

    if (screen === "loading") {
      pushLine("");
      pushLine(
        `  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} ${mode === "branches" ? "Discovering repositories & branches" : "Discovering worktrees"} gently (nice -n 15)...${UI.reset}`,
      );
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
      while (frameLines.length < rows - 2) pushLine("");
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      pushLine(`  ${UI.fgMuted}Press Esc, ?, Space, or Enter to return to list${UI.reset}`);
      flushFrame(frameLines, rows, cols);
      return;
    }

    if (screen === "cleaning" || screen === "summary") {
      pushLine("");
      if (cleanMode === "worktrees") {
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
      } else {
        if (screen === "cleaning") {
          pushLine(
            `  ${UI.fgAccent}${SPINNER_FRAMES[spinnerTick]} Deleting branches sequentially (${branchCleanProgress.index}/${branchCleanProgress.total})${UI.reset}`,
          );
          pushLine(`  ${UI.fgMuted}${truncate(branchCleanProgress.currentBranch, cols - 4)}${UI.reset}`);
        } else if (branchCleanSummary) {
          pushLine(
            `  ${UI.fgSafe}✓ Done${UI.reset}  Deleted: ${UI.bold}${branchCleanSummary.deletedCount}${UI.reset}  │  Skipped: ${branchCleanSummary.skippedCount}  │  Failed: ${branchCleanSummary.failedCount}`,
          );
        }
        pushLine("");
        const maxLogRows = Math.max(4, rows - frameLines.length - 3);
        const recent = branchCleanResults.slice(-maxLogRows);
        for (const item of recent) {
          const icon =
            item.status === "failed"
              ? `${UI.fgRisk}✕${UI.reset}`
              : item.status === "skipped"
                ? `${UI.fgWarn}↷${UI.reset}`
                : `${UI.fgSafe}✓${UI.reset}`;
          const detail = item.message
            ? ` ${UI.fgMuted}(${truncate(item.message, 36)})${UI.reset}`
            : ` ${UI.fgMuted}(${item.method})${UI.reset}`;
          pushLine(
            `  ${icon} ${padRight(item.status, 8)} ${truncate(`${item.record.repoName}: ${item.record.name}`, Math.max(20, cols - 52))}${detail}`,
          );
        }
      }

      if (screen === "summary") {
        while (frameLines.length < rows - 2) pushLine("");
        pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
        pushLine(
          `  ${UI.bold}[Enter / Esc]${UI.reset} Back to list   ${UI.bold}[r]${UI.reset} Rescan   ${UI.bold}[q]${UI.reset} Quit`,
        );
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
        pushLine(
          `  Targets: ${UI.bold}${confirmWorktreeTargets.length}${UI.reset} worktree(s)${sourceNote}  │  Estimated space: ${UI.bold}${formatBytes(targetBytes)}${UI.reset}`,
        );
        pushLine(
          `  Action:  ${trashMode ? `${UI.fgSafe}Move to OS Trash + prune${UI.reset}` : `${UI.fgRisk}Permanent Delete${UI.reset}`}${deleteBranches ? ` ${UI.fgMuted}+ delete merged branches${UI.reset}` : ""}`,
        );
        pushLine("");
        const maxPreviewItems = Math.max(3, rows - 13);
        for (const item of confirmWorktreeTargets.slice(0, maxPreviewItems)) {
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
        if (confirmWorktreeTargets.length > maxPreviewItems) {
          pushLine(`    ${UI.fgMuted}… and ${confirmWorktreeTargets.length - maxPreviewItems} more${UI.reset}`);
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
      } else {
        const dangerItems = confirmBranchTargets.filter((r) => r.safety === "danger");
        const checkedOutCount = confirmBranchTargets.filter((r) => r.checkedOutPath !== null).length;
        pushLine("");
        pushLine(`  ${UI.bold}${UI.fgStrong}Confirm Branch Cleanup${UI.reset}`);
        pushLine(
          `  Targets: ${UI.bold}${confirmBranchTargets.length}${UI.reset} branch(es)${sourceNote}`,
        );
        pushLine(
          `  Action:  ${UI.fgWarn}Delete local branch refs (git branch -d / -D)${UI.reset}`,
        );
        pushLine("");
        const maxPreviewItems = Math.max(3, rows - 13);
        for (const item of confirmBranchTargets.slice(0, maxPreviewItems)) {
          const tag =
            item.safety === "danger"
              ? `${UI.fgRisk}▲ risk${UI.reset}`
              : item.safety === "caution"
                ? `${UI.fgWarn}◐ warn${UI.reset}`
                : `${UI.fgSafe}● safe${UI.reset}`;
          pushLine(
            `    ${tag}  ${truncate(`${item.repoName}: ${item.name}`, Math.max(20, cols - 44))} ${UI.fgMuted}(${item.safetyReasons.join(", ")})${UI.reset}`,
          );
        }
        if (confirmBranchTargets.length > maxPreviewItems) {
          pushLine(`    ${UI.fgMuted}… and ${confirmBranchTargets.length - maxPreviewItems} more${UI.reset}`);
        }
        while (frameLines.length < rows - 4) pushLine("");
        pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
        if (dangerItems.length > 0) {
          const checkedNote =
            checkedOutCount > 0 ? ` (${checkedOutCount} checked out will still be skipped)` : "";
          pushLine(
            `  ${UI.fgRisk}${UI.bold}WARNING:${UI.reset} ${dangerItems.length} branch(es) are unmerged, protected, or checked out${checkedNote}.`,
          );
          pushLine(`  Type ${UI.bold}FORCE${UI.reset} + Enter to proceed, or Esc to cancel: ${confirmInput}_`);
        } else {
          pushLine(`  Press ${UI.bold}[y / Enter]${UI.reset} to confirm, or ${UI.bold}[n / Esc]${UI.reset} to cancel.`);
          pushLine("");
        }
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

    if (currentState.cursor < currentState.scrollOffset) {
      currentState.scrollOffset = currentState.cursor;
    }
    if (currentState.cursor >= currentState.scrollOffset + listHeight) {
      currentState.scrollOffset = currentState.cursor - listHeight + 1;
    }

    const rangeBounds = getVisualRangeBounds(
      currentState.visualAnchor,
      currentState.cursor,
      currentState.visibleRecords.length,
    );

    if (mode === "worktrees") {
      const repoW = cols >= 110 ? 18 : 15;
      const branchW = cols >= 120 ? 22 : 16;
      const stateW = 19;
      const ageW = 7;
      const sizeW = 8;
      const prefixW = 13;
      const gapsW = 5;
      const pathW = Math.max(14, cols - prefixW - repoW - branchW - stateW - ageW - sizeW - gapsW);

      pushLine(
        `  ${UI.fgMuted}SEL RISK   ${padRight("REPO", repoW)} ${padRight("BRANCH", branchW)} ${padRight("STATE", stateW)} ${padRight("AGE", ageW)} ${padLeft("SIZE", sizeW)} PATH${UI.reset}`,
      );

      if (wtState.visibleRecords.length === 0) {
        pushLine("");
        pushLine(`  ${UI.fgMuted}No worktrees match the current filter.${UI.reset}`);
        for (let i = 2; i < listHeight; i++) pushLine("");
      } else {
        for (let rowIdx = 0; rowIdx < listHeight; rowIdx++) {
          const idx = wtState.scrollOffset + rowIdx;
          if (idx >= wtState.visibleRecords.length) {
            pushLine("");
            continue;
          }
          const rec = wtState.visibleRecords[idx];
          const isCursor = idx === wtState.cursor;
          const isSelected = wtState.selectedIds.has(rec.id);
          const inRange = rangeBounds !== null && idx >= rangeBounds.start && idx <= rangeBounds.end;

          const cursorBar = isCursor
            ? `${UI.fgAccent}┃${UI.reset}`
            : inRange
              ? `${UI.fgAccent}▌${UI.reset}`
              : " ";
          const checkbox = isSelected
            ? `${UI.fgAccent}[●]${UI.reset}`
            : inRange
              ? `${UI.fgAccent}[◆]${UI.reset}`
              : `${UI.fgMuted}[ ]${UI.reset}`;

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
          const rowBg = isCursor ? UI.bgCursor : inRange ? UI.bgRange : undefined;
          pushLine(line, rowBg);
        }
      }

      // Bottom Inspector panel (worktrees)
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      const current = wtState.visibleRecords[wtState.cursor];
      if (current) {
        const pos = `${wtState.cursor + 1}/${wtState.visibleRecords.length}`;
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
    } else {
      const repoW = cols >= 110 ? 18 : 15;
      const branchW = cols >= 120 ? 28 : 20;
      const stateW = 19;
      const ageW = 7;
      const prefixW = 13;
      const gapsW = 4;
      const extraW = Math.max(16, cols - prefixW - repoW - branchW - stateW - ageW - gapsW);

      pushLine(
        `  ${UI.fgMuted}SEL RISK   ${padRight("REPO", repoW)} ${padRight("BRANCH", branchW)} ${padRight("STATE", stateW)} ${padRight("AGE", ageW)} UPSTREAM / COMMIT${UI.reset}`,
      );

      if (brState.visibleRecords.length === 0) {
        pushLine("");
        pushLine(`  ${UI.fgMuted}No local branches match the current filter.${UI.reset}`);
        for (let i = 2; i < listHeight; i++) pushLine("");
      } else {
        for (let rowIdx = 0; rowIdx < listHeight; rowIdx++) {
          const idx = brState.scrollOffset + rowIdx;
          if (idx >= brState.visibleRecords.length) {
            pushLine("");
            continue;
          }
          const rec = brState.visibleRecords[idx];
          const isCursor = idx === brState.cursor;
          const isSelected = brState.selectedIds.has(rec.id);
          const inRange = rangeBounds !== null && idx >= rangeBounds.start && idx <= rangeBounds.end;

          const cursorBar = isCursor
            ? `${UI.fgAccent}┃${UI.reset}`
            : inRange
              ? `${UI.fgAccent}▌${UI.reset}`
              : " ";
          const checkbox = isSelected
            ? `${UI.fgAccent}[●]${UI.reset}`
            : inRange
              ? `${UI.fgAccent}[◆]${UI.reset}`
              : `${UI.fgMuted}[ ]${UI.reset}`;

          const riskBadge =
            rec.safety === "safe"
              ? `${UI.fgSafe}● safe${UI.reset}`
              : rec.safety === "caution"
                ? `${UI.fgWarn}◐ warn${UI.reset}`
                : `${UI.fgRisk}▲ risk${UI.reset}`;

          const repoCol = padRight(truncate(rec.repoName, repoW), repoW);
          const branchCol = padRight(truncate(rec.name, branchW), branchW);
          const stateCol = padRight(truncate(branchStatusSummary(rec), stateW), stateW);
          const ageCol = padRight(formatRelativeTime(rec.lastActiveMs), ageW);

          const upstreamLabel = rec.upstream
            ? `${rec.upstream}${rec.upstreamGone ? " [gone]" : ""}`
            : "";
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

      // Bottom Inspector panel (branches)
      pushLine(`${UI.fgRule}${"─".repeat(cols)}${UI.reset}`);
      const current = brState.visibleRecords[brState.cursor];
      if (current) {
        const pos = `${brState.cursor + 1}/${brState.visibleRecords.length}`;
        const tierText =
          current.safety === "safe"
            ? `${UI.fgSafe}● safe${UI.reset}`
            : current.safety === "caution"
              ? `${UI.fgWarn}◐ warn${UI.reset}`
              : `${UI.fgRisk}▲ risk${UI.reset}`;
        const mergedText =
          current.merged === true
            ? current.mergedInto ?? "yes"
            : current.merged === false
              ? "no"
              : "unknown";
        const trackParts: string[] = [];
        if (current.upstreamGone) trackParts.push("gone");
        else {
          if (current.upstreamAhead) trackParts.push(`ahead ${current.upstreamAhead}`);
          if (current.upstreamBehind) trackParts.push(`behind ${current.upstreamBehind}`);
        }
        const upstreamDisplay = current.upstream
          ? `${current.upstream}${trackParts.length > 0 ? ` (${trackParts.join(", ")})` : ""}`
          : "none";

        pushLine(
          `  ${UI.bold}${UI.fgAccent}Inspector${UI.reset} ${UI.fgMuted}[${pos}]${UI.reset}  ${tierText} ${UI.fgMuted}· ${current.safetyReasons.join(", ")}${UI.reset}`,
        );
        pushLine(
          `  ${UI.fgMuted}Branch${UI.reset} ${truncate(current.name, Math.floor(cols * 0.42))}${current.headSha ? ` (${current.headSha})` : ""}  ${UI.fgMuted}Kind${UI.reset} ${current.kind}  ${UI.fgMuted}Merged${UI.reset} ${mergedText}`,
        );
        pushLine(
          `  ${UI.fgMuted}Repo  ${UI.reset} ${truncateMiddle(shortenHome(current.repoPath), Math.floor(cols * 0.42))}  ${UI.fgMuted}Upstream${UI.reset} ${truncate(upstreamDisplay, Math.max(16, Math.floor(cols * 0.35)))}`,
        );
        if (current.checkedOutPath) {
          pushLine(
            `  ${UI.fgMuted}WtPath${UI.reset} ${truncateMiddle(shortenHome(current.checkedOutPath), Math.floor(cols * 0.42))}  ${UI.fgMuted}Commit${UI.reset} ${truncate(current.lastCommitSubject ?? "-", Math.max(16, Math.floor(cols * 0.35)))}`,
          );
        } else {
          pushLine(
            `  ${UI.fgMuted}Commit${UI.reset} ${truncate(current.lastCommitSubject ?? "-", cols - 10)}`,
          );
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
      pushLine(
        `  ${UI.fgSearch}Search:${UI.reset} ${searchDraft}_  ${UI.fgMuted}(Enter apply · Ctrl+U clear · Esc cancel)${UI.reset}`,
      );
    } else if (rangeBounds !== null) {
      const rangeCount = rangeBounds.end - rangeBounds.start + 1;
      pushLine(
        `  ${UI.fgAccent}${UI.bold}VISUAL (${rangeCount} in range)${UI.reset} ${UI.fgMuted}· ↑↓/jk/g/G Extend · Space/v Commit · d/↵ Clean · Esc Cancel${UI.reset}`,
      );
    } else {
      const help =
        cols >= 120
          ? "↑↓/jk Move · Space Sel · v Range · a Safe · V All · m Repo · Tab Mode · / Find · f Flt · s Sort · d/↵ Del · ? Help · q"
          : cols >= 96
            ? "Space Sel · v Range · a Safe · Tab Mode · / Find · f Flt · s Sort · d/↵ Del · ? Help · q Quit"
            : "Space Sel · a Safe · Tab Mode · / Find · d/↵ Del · ? · q";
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

      if (screen === "help") {
        if (
          str === "?" ||
          str === "q" ||
          str === " " ||
          key.name === "escape" ||
          key.name === "return" ||
          key.name === "enter"
        ) {
          screen = "list";
          requestRender();
        }
        return;
      }

      if (screen === "summary") {
        if (str === "q") {
          exitTui();
        } else if (str === "r") {
          void startScan();
        } else if (
          key.name === "return" ||
          key.name === "enter" ||
          key.name === "escape" ||
          str === " "
        ) {
          if (cleanMode === "worktrees") {
            const removed = pruneCleanedRecords(wtState, cleanResults);
            confirmWorktreeTargets = [];
            confirmFromCursor = false;
            screen = "list";
            wtState.statusLine = cleanSummary
              ? `Cleaned ${removed} worktree(s) · Freed ${formatBytes(cleanSummary.freedBytes)}`
              : "Returned to list";
          } else {
            const deleted = pruneCleanedBranches(brState, branchCleanResults);
            confirmBranchTargets = [];
            confirmFromCursor = false;
            screen = "list";
            brState.statusLine = branchCleanSummary
              ? `Deleted ${deleted} branch(es)`
              : "Returned to list";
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
        const hasDanger =
          confirmMode === "worktrees"
            ? confirmWorktreeTargets.some((r) => r.dirty || r.locked)
            : confirmBranchTargets.some((r) => r.safety === "danger");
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
                void startWorktreeClean(confirmWorktreeTargets, true);
              } else {
                void startBranchClean(confirmBranchTargets, true);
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
              void startWorktreeClean(confirmWorktreeTargets, false);
            } else {
              void startBranchClean(confirmBranchTargets, false);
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

      // List mode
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
        void switchMode(mode === "worktrees" ? "branches" : "worktrees");
        return;
      }
      if (str === "1") {
        void switchMode("worktrees");
        return;
      }
      if (str === "2") {
        void switchMode("branches");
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
      if ((key.shift && key.name === "up") || str === "K") {
        stepSelect(currentState, -1);
        requestRender();
        return;
      }
      if ((key.shift && key.name === "down") || str === "J") {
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
        currentState.cursor = Math.min(
          Math.max(0, currentState.visibleRecords.length - 1),
          currentState.cursor + 10,
        );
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
          if (currentState.selectedIds.has(current.id)) currentState.selectedIds.delete(current.id);
          else currentState.selectedIds.add(current.id);
          if (currentState.cursor < currentState.visibleRecords.length - 1) currentState.cursor++;
          requestRender();
        }
        return;
      }
      if ((key.ctrl && key.name === "a") || str === "V") {
        const res = toggleAllVisible(currentState);
        const itemNoun = mode === "worktrees" ? "worktree" : "branch";
        currentState.statusLine =
          res.count === 0
            ? `No visible ${mode}`
            : `${res.selected ? "Selected" : "Deselected"} ${res.count} visible ${itemNoun}(s)`;
        requestRender();
        return;
      }
      if (str === "a") {
        const added = selectSafeVisible(currentState);
        const itemNoun = mode === "worktrees" ? "worktree" : "branch";
        currentState.statusLine =
          added > 0
            ? `Selected ${added} safe ${itemNoun}(s)`
            : `No additional safe ${mode} in current view`;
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
          const nextIdx =
            (BRANCH_FILTER_ORDER.indexOf(brState.filterMode) + 1) % BRANCH_FILTER_ORDER.length;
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
          const nextIdx =
            (BRANCH_SORT_ORDER.indexOf(brState.sortField) + 1) % BRANCH_SORT_ORDER.length;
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
        void startScan();
        return;
      }
      if (
        key.name === "return" ||
        key.name === "enter" ||
        str === "d" ||
        key.name === "delete" ||
        key.name === "backspace"
      ) {
        enterConfirm();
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
