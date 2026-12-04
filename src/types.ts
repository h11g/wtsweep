export type WorktreeKind = "linked" | "prunable" | "orphan";

export type SafetyTier = "safe" | "caution" | "danger";

export type SizeState = "pending" | "computing" | "done" | "skipped" | "error";

export type ThemeMode = "auto" | "dark" | "light";

export interface RawDiscoveredWorktree {
  id: string;
  kind: WorktreeKind;
  path: string;
  gitdir: string | null;
  mainRepoPath: string | null;
  worktreeName: string;
  locked: boolean;
  lockReason: string | null;
  prunableReason: string | null;
}

export interface WorktreeRecord extends RawDiscoveredWorktree {
  mainRepoName: string;
  branch: string | null;
  headSha: string | null;
  detached: boolean;
  dirty: boolean;
  modifiedCount: number;
  untrackedCount: number;
  merged: boolean | null;
  mergedInto: string | null;
  aheadCount: number | null;
  behindCount: number | null;
  lastCommitSubject: string | null;
  lastCommitTimeMs: number | null;
  lastActiveMs: number | null;
  sizeBytes: number | null;
  sizeState: SizeState;
  safety: SafetyTier;
  safetyReasons: string[];
  sourceHint: string | null;
}

export interface WtsweepConfig {
  roots: string[];
  excludes: string[];
  defaultTrash: boolean;
  defaultDeleteBranches: boolean;
  theme: ThemeMode;
  scanConcurrency: number;
  sizeConcurrency: number;
  deleteConcurrency: number;
  maxDepth: number;
}

export interface ScanOptions {
  roots: string[];
  excludes: string[];
  maxDepth: number;
  scanConcurrency: number;
  computeSize: boolean;
  sizeConcurrency: number;
  signal?: AbortSignal;
  onProgress?: (event: ScanProgressEvent) => void;
}

export type ScanProgressEvent =
  | { phase: "discovering"; dirsScanned: number; foundCount: number; currentDir: string }
  | { phase: "inspecting"; completed: number; total: number; currentPath: string }
  | { phase: "sizing"; completed: number; total: number; recordId: string; sizeBytes: number | null }
  | { phase: "done"; total: number };

export interface CleanOptions {
  trash: boolean;
  trashDir?: string;
  deleteBranches: boolean;
  force: boolean;
  dryRun: boolean;
  concurrency: number;
  pauseBetweenMs: number;
  signal?: AbortSignal;
  onProgress?: (event: CleanProgressEvent) => void;
}

export interface CleanItemResult {
  record: WorktreeRecord;
  status: "removed" | "trashed" | "pruned" | "dry-run" | "skipped" | "failed";
  method: string;
  branchDeleted: string | null;
  freedBytes: number;
  message?: string;
}

export type CleanProgressEvent =
  | { type: "start"; index: number; total: number; record: WorktreeRecord }
  | { type: "finish"; index: number; total: number; result: CleanItemResult };

export interface CleanSummary {
  results: CleanItemResult[];
  removedCount: number;
  skippedCount: number;
  failedCount: number;
  freedBytes: number;
  branchesDeleted: string[];
}
