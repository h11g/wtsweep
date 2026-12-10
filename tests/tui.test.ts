import { describe, expect, test } from "bun:test";
import { truncateMiddle } from "../src/format.js";
import {
  commitVisualRange,
  createBranchListState,
  createListState,
  fitAnsiLine,
  getVisualRangeBounds,
  invertVisibleSelection,
  pruneCleanedBranches,
  pruneCleanedRecords,
  refreshBranchVisibleState,
  refreshVisibleState,
  resolveCleanTargets,
  selectSafeVisible,
  stepSelect,
  toggleAllVisible,
  toggleRepoVisible,
} from "../src/tui.js";
import type {
  BranchCleanItemResult,
  BranchRecord,
  CleanItemResult,
  SafetyTier,
  WorktreeRecord,
} from "../src/types.js";

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function makeRecord(
  id: string,
  opts: {
    repo?: string;
    safety?: SafetyTier;
    dirty?: boolean;
    locked?: boolean;
  } = {},
): WorktreeRecord {
  const repo = opts.repo ?? "repo-a";
  const safety = opts.safety ?? "safe";
  return {
    id,
    kind: "linked",
    path: `/tmp/${repo}/${id}`,
    gitdir: `/tmp/${repo}/.git/worktrees/${id}`,
    mainRepoPath: `/tmp/${repo}`,
    worktreeName: id,
    locked: Boolean(opts.locked),
    lockReason: null,
    prunableReason: null,
    mainRepoName: repo,
    branch: `feat/${id}`,
    headSha: "abc1234",
    detached: false,
    dirty: Boolean(opts.dirty),
    modifiedCount: opts.dirty ? 1 : 0,
    untrackedCount: 0,
    merged: safety === "safe",
    mergedInto: safety === "safe" ? "main" : null,
    aheadCount: safety === "caution" ? 1 : 0,
    behindCount: 0,
    lastCommitSubject: "test commit",
    lastCommitTimeMs: 1_700_000_000_000,
    lastActiveMs: 1_700_000_000_000,
    sizeBytes: 1024,
    sizeState: "done",
    safety,
    safetyReasons: [safety],
    sourceHint: null,
  };
}

describe("TUI formatting helpers", () => {
  test("fitAnsiLine strictly caps visible width and preserves full-row background across inner resets", () => {
    const bg = "\x1b[48;5;237m";
    const colored = `\x1b[38;5;78m● safe\x1b[0m  repo-name  /very/long/path/to/worktree`;
    const fitted = fitAnsiLine(colored, 24, bg);

    expect(stripAnsi(fitted).length).toBe(24);
    // Background sequence appears at start AND right after inner \x1b[0m reset
    expect(fitted.startsWith(bg)).toBe(true);
    expect(fitted.includes(`\x1b[0m${bg}`)).toBe(true);
    expect(fitted.endsWith("\x1b[0m")).toBe(true);

    const shortFitted = fitAnsiLine(`\x1b[38;5;81mhi\x1b[0m`, 10, bg);
    expect(stripAnsi(shortFitted)).toBe("hi        ");
  });

  test("fitAnsiLine respects double-width CJK characters", () => {
    const fitted = fitAnsiLine("修复工作树清理性能问题", 9);
    // 4 CJK chars = 8 columns; 5th char would exceed 9 columns
    expect(stripAnsi(fitted)).toBe("修复工作");
  });

  test("truncateMiddle keeps both prefix and leaf name readable", () => {
    const p = "/private/tmp/claude-501/-Users-alex-Code-sample-project/scratchpad";
    const shortened = truncateMiddle(p, 36);
    expect(shortened.length).toBe(36);
    expect(shortened.startsWith("/private/tmp/")).toBe(true);
    expect(shortened.endsWith("/scratchpad")).toBe(true);
  });
});

describe("TUI quick selection and deletion helpers", () => {
  test("visual range bounds and smart commit toggle", () => {
    const state = createListState();
    state.allRecords = [
      makeRecord("w1"),
      makeRecord("w2"),
      makeRecord("w3"),
      makeRecord("w4"),
    ];
    state.visibleRecords = [...state.allRecords];
    state.visualAnchor = 3;
    state.cursor = 1;

    expect(getVisualRangeBounds(state.visualAnchor, state.cursor, state.visibleRecords.length)).toEqual({
      start: 1,
      end: 3,
    });

    const firstCommit = commitVisualRange(state);
    expect(firstCommit).toEqual({ count: 3, selected: true });
    expect(state.visualAnchor).toBeNull();
    expect([...state.selectedIds]).toEqual(["w2", "w3", "w4"]);

    // Committing the same fully-selected range deselects all items in the range
    state.visualAnchor = 1;
    state.cursor = 2;
    const secondCommit = commitVisualRange(state);
    expect(secondCommit).toEqual({ count: 2, selected: false });
    expect([...state.selectedIds]).toEqual(["w4"]);
  });

  test("stepSelect selects current and adjacent rows continuously", () => {
    const state = createListState();
    state.allRecords = [makeRecord("w1"), makeRecord("w2"), makeRecord("w3")];
    state.visibleRecords = [...state.allRecords];
    state.cursor = 0;

    stepSelect(state, 1);
    expect(state.cursor).toBe(1);
    expect([...state.selectedIds]).toEqual(["w1", "w2"]);

    stepSelect(state, 1);
    expect(state.cursor).toBe(2);
    expect([...state.selectedIds]).toEqual(["w1", "w2", "w3"]);
  });

  test("toggleAllVisible, selectSafeVisible, invertVisibleSelection, and toggleRepoVisible", () => {
    const state = createListState();
    state.allRecords = [
      makeRecord("s1", { repo: "alpha", safety: "safe" }),
      makeRecord("c1", { repo: "alpha", safety: "caution" }),
      makeRecord("d1", { repo: "beta", safety: "danger", dirty: true }),
    ];
    state.visibleRecords = [...state.allRecords];

    expect(selectSafeVisible(state)).toBe(1);
    expect([...state.selectedIds]).toEqual(["s1"]);

    expect(toggleAllVisible(state)).toEqual({ count: 3, selected: true });
    expect(state.selectedIds.size).toBe(3);

    expect(toggleAllVisible(state)).toEqual({ count: 3, selected: false });
    expect(state.selectedIds.size).toBe(0);

    state.cursor = 0; // alpha
    expect(toggleRepoVisible(state)).toEqual({ repoName: "alpha", count: 2, selected: true });
    expect([...state.selectedIds]).toEqual(["s1", "c1"]);

    expect(invertVisibleSelection(state)).toBe(1);
    expect([...state.selectedIds]).toEqual(["d1"]);
  });

  test("resolveCleanTargets handles visual range, explicit selection, and single cursor fallback", () => {
    const state = createListState();
    state.allRecords = [makeRecord("w1"), makeRecord("w2"), makeRecord("w3")];
    state.visibleRecords = [...state.allRecords];
    state.cursor = 1;

    // 1. Nothing selected -> falls back to current row without mutating selectedIds
    const single = resolveCleanTargets(state);
    expect(single.fromCursor).toBe(true);
    expect(single.targets.map((r) => r.id)).toEqual(["w2"]);
    expect(state.selectedIds.size).toBe(0);

    // 2. Visual range active -> adds range into selectedIds and targets it
    state.visualAnchor = 0;
    state.cursor = 2;
    const ranged = resolveCleanTargets(state);
    expect(ranged.fromCursor).toBe(false);
    expect(ranged.targets.map((r) => r.id)).toEqual(["w1", "w2", "w3"]);
    expect(state.visualAnchor).toBeNull();
    expect(state.selectedIds.size).toBe(3);

    // 3. Explicit selection -> targets selectedIds
    state.selectedIds.delete("w2");
    const explicit = resolveCleanTargets(state);
    expect(explicit.fromCursor).toBe(false);
    expect(explicit.targets.map((r) => r.id)).toEqual(["w1", "w3"]);
  });

  test("pruneCleanedRecords removes cleaned items and keeps failed/skipped items in list", () => {
    const state = createListState();
    const w1 = makeRecord("w1");
    const w2 = makeRecord("w2");
    const w3 = makeRecord("w3");
    state.allRecords = [w1, w2, w3];
    state.selectedIds = new Set(["w1", "w2", "w3"]);
    refreshVisibleState(state);

    const results: CleanItemResult[] = [
      { record: w1, status: "trashed", method: "rename->Trash", branchDeleted: null, freedBytes: 1024 },
      { record: w2, status: "failed", method: "rm", branchDeleted: null, freedBytes: 0, message: "EACCES" },
    ];

    const removed = pruneCleanedRecords(state, results);
    expect(removed).toBe(1);
    expect(state.allRecords.map((r) => r.id)).toEqual(["w2", "w3"]);
    expect(state.visibleRecords.map((r) => r.id)).toEqual(["w2", "w3"]);
    expect([...state.selectedIds]).toEqual(["w2", "w3"]);
  });

  test("branch list state supports generic selection, repo toggle, and pruning", () => {
    const makeBranch = (
      id: string,
      repo: string,
      safety: SafetyTier,
    ): BranchRecord => ({
      id,
      kind: safety === "safe" ? "merged" : safety === "caution" ? "gone" : "unmerged",
      name: `feat/${id}`,
      repoPath: `/tmp/${repo}`,
      repoName: repo,
      headSha: "abc1234",
      isCurrent: false,
      checkedOutPath: null,
      isProtectedName: false,
      upstream: null,
      upstreamGone: safety === "caution",
      upstreamAhead: null,
      upstreamBehind: null,
      merged: safety === "safe",
      mergedInto: safety === "safe" ? "main" : null,
      aheadCount: safety === "danger" ? 2 : 0,
      behindCount: 0,
      lastCommitSubject: "branch commit",
      lastCommitTimeMs: 1_700_000_000_000,
      lastActiveMs: 1_700_000_000_000,
      safety,
      safetyReasons: [safety],
      sourceHint: null,
    });

    const state = createBranchListState();
    const b1 = makeBranch("b1", "repo-a", "safe");
    const b2 = makeBranch("b2", "repo-a", "caution");
    const b3 = makeBranch("b3", "repo-b", "danger");
    state.allRecords = [b1, b2, b3];
    refreshBranchVisibleState(state);

    expect(selectSafeVisible(state)).toBe(1);
    expect([...state.selectedIds]).toEqual(["b1"]);

    state.selectedIds.clear();
    state.cursor = 0; // repo-a
    expect(toggleRepoVisible(state)).toEqual({
      repoName: "repo-a",
      count: 2,
      selected: true,
    });
    expect([...state.selectedIds]).toEqual(["b1", "b2"]);

    const resolved = resolveCleanTargets(state);
    expect(resolved.fromCursor).toBe(false);
    expect(resolved.targets.map((b) => b.id)).toEqual(["b1", "b2"]);

    const results: BranchCleanItemResult[] = [
      { record: b1, status: "deleted", method: "git branch -d" },
      { record: b2, status: "failed", method: "error", message: "failed" },
    ];
    expect(pruneCleanedBranches(state, results)).toBe(1);
    expect(state.allRecords.map((b) => b.id)).toEqual(["b2", "b3"]);
    expect([...state.selectedIds]).toEqual(["b2"]);
  });
});
