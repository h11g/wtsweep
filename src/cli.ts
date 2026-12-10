import path from "node:path";
import {
  cleanBranches,
  filterBranches,
  inspectBranches,
  sortBranches,
  type BranchFilterMode,
  type BranchSortField,
} from "./branches.js";
import { cleanWorktrees } from "./cleaner.js";
import {
  expandHome,
  getConfigPath,
  loadConfig,
  resolveEffectiveRoots,
  saveConfig,
} from "./config.js";
import { discoverRepositories, discoverWorktrees } from "./discovery.js";
import { formatBranchTable, formatBytes, formatTable, shortenHome } from "./format.js";
import { computeSizesInBackground, inspectWorktrees } from "./inspector.js";
import {
  filterRecords,
  parseDurationMs,
  sortRecords,
  type FilterMode,
  type SortField,
} from "./safety.js";
import { runTui } from "./tui.js";
import type { BranchRecord, ThemeMode, WorktreeRecord, WtsweepConfig } from "./types.js";

const VERSION = "1.1.0";

interface ParsedArgs {
  command: "tui" | "scan" | "clean" | "branches" | "config" | "help" | "version";
  branchAction: "tui" | "scan" | "clean";
  positionals: string[];
  roots: string[];
  excludes: string[];
  maxDepth?: number;
  noSize: boolean;
  json: boolean;
  trash?: boolean;
  deleteBranches?: boolean;
  force: boolean;
  dryRun: boolean;
  yes: boolean;
  onlySafe: boolean;
  olderThan?: string;
  filter?: string;
  sort?: string;
  theme?: ThemeMode;
  match?: string;
  pauseMs: number;
}

const VALID_FILTERS = new Set<FilterMode>([
  "all",
  "safe",
  "caution",
  "danger",
  "dirty",
  "prunable",
  "orphan",
]);

const VALID_SORTS = new Set<SortField>(["safety", "size", "age", "repo", "path"]);

const VALID_BRANCH_FILTERS = new Set<BranchFilterMode>([
  "all",
  "safe",
  "caution",
  "danger",
  "merged",
  "gone",
  "unmerged",
  "checked-out",
]);

const VALID_BRANCH_SORTS = new Set<BranchSortField>(["safety", "age", "repo", "name"]);

function parseCliArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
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
    pauseMs: 50,
  };

  let commandSet = false;
  let branchActionSet = false;
  const takeValue = (idx: number, flag: string): [string, number] => {
    const val = argv[idx + 1];
    if (val === undefined || val.startsWith("-")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return [val, idx + 1];
  };

  for (let i = 0; i < argv.length; i++) {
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
      if (!Number.isFinite(n) || n < 1) throw new Error(`Invalid --max-depth: ${val}`);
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
      if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid --pause-ms: ${val}`);
      parsed.pauseMs = Math.trunc(n);
      i = next;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      parsed.positionals.push(arg);
    }
  }

  if (parsed.command === "branches") {
    if (parsed.filter && !VALID_BRANCH_FILTERS.has(parsed.filter as BranchFilterMode)) {
      throw new Error(
        `Invalid --filter "${parsed.filter}" for branches. Expected: ${Array.from(VALID_BRANCH_FILTERS).join(", ")}`,
      );
    }
    if (parsed.sort && !VALID_BRANCH_SORTS.has(parsed.sort as BranchSortField)) {
      throw new Error(
        `Invalid --sort "${parsed.sort}" for branches. Expected: ${Array.from(VALID_BRANCH_SORTS).join(", ")}`,
      );
    }
  } else {
    if (parsed.filter && !VALID_FILTERS.has(parsed.filter as FilterMode)) {
      throw new Error(
        `Invalid --filter "${parsed.filter}". Expected: ${Array.from(VALID_FILTERS).join(", ")}`,
      );
    }
    if (parsed.sort && !VALID_SORTS.has(parsed.sort as SortField)) {
      throw new Error(
        `Invalid --sort "${parsed.sort}". Expected: ${Array.from(VALID_SORTS).join(", ")}`,
      );
    }
  }

  return parsed;
}

function printHelp(): void {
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

async function runScan(args: ParsedArgs): Promise<WorktreeRecord[]> {
  const config = loadConfig();
  const roots = resolveEffectiveRoots(args.roots, config);
  const excludes = [...config.excludes, ...args.excludes];
  const maxDepth = args.maxDepth ?? config.maxDepth;

  const discovered = await discoverWorktrees({
    roots,
    excludes,
    maxDepth,
    concurrency: config.scanConcurrency,
  });

  const inspected = await inspectWorktrees(discovered, {
    concurrency: config.scanConcurrency,
  });

  if (!args.noSize) {
    await computeSizesInBackground(inspected, {
      concurrency: config.sizeConcurrency,
    });
  }

  let olderThanMs: number | null = null;
  if (args.olderThan) {
    olderThanMs = parseDurationMs(args.olderThan);
    if (olderThanMs === null) {
      throw new Error(`Invalid duration "${args.olderThan}". Example: 12h, 7d, 2w`);
    }
  }

  const mode: FilterMode = args.onlySafe
    ? "safe"
    : ((args.filter as FilterMode | undefined) ?? "all");
  const sort: SortField = (args.sort as SortField | undefined) ?? "safety";
  const filtered = filterRecords(inspected, {
    mode,
    query: args.match,
    olderThanMs,
  });
  return sortRecords(filtered, sort);
}

async function runBranchScan(args: ParsedArgs): Promise<BranchRecord[]> {
  const config = loadConfig();
  const roots = resolveEffectiveRoots(args.roots, config);
  const excludes = [...config.excludes, ...args.excludes];
  const maxDepth = args.maxDepth ?? config.maxDepth;

  const repos = await discoverRepositories({
    roots,
    excludes,
    maxDepth,
    concurrency: config.scanConcurrency,
  });

  const inspected = await inspectBranches(repos, {
    concurrency: config.scanConcurrency,
  });

  let olderThanMs: number | null = null;
  if (args.olderThan) {
    olderThanMs = parseDurationMs(args.olderThan);
    if (olderThanMs === null) {
      throw new Error(`Invalid duration "${args.olderThan}". Example: 12h, 7d, 2w`);
    }
  }

  const mode: BranchFilterMode = args.onlySafe
    ? "safe"
    : ((args.filter as BranchFilterMode | undefined) ?? "all");
  const sort: BranchSortField = (args.sort as BranchSortField | undefined) ?? "safety";
  const filtered = filterBranches(inspected, {
    mode,
    query: args.match,
    olderThanMs,
  });
  return sortBranches(filtered, sort);
}

function resolveThemeHint(args: ParsedArgs, config: WtsweepConfig) {
  return args.theme === "dark" || args.theme === "light"
    ? args.theme
    : config.theme === "dark" || config.theme === "light"
      ? config.theme
      : undefined;
}

async function handleConfigCommand(positionals: string[]): Promise<void> {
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
      if (!target) throw new Error("Usage: wtsweep config add-root <dir>");
      const abs = path.resolve(expandHome(target));
      if (!config.roots.includes(abs)) config.roots.push(abs);
      saveConfig(config, configPath);
      console.log(`Added root: ${abs}`);
      return;
    }
    case "rm-root": {
      const target = positionals[1];
      if (!target) throw new Error("Usage: wtsweep config rm-root <dir>");
      const abs = path.resolve(expandHome(target));
      config.roots = config.roots.filter((r) => r !== abs && r !== target);
      saveConfig(config, configPath);
      console.log(`Removed root: ${abs}`);
      return;
    }
    case "add-exclude": {
      const target = positionals[1];
      if (!target) throw new Error("Usage: wtsweep config add-exclude <name-or-path>");
      if (!config.excludes.includes(target)) config.excludes.push(target);
      saveConfig(config, configPath);
      console.log(`Added exclude: ${target}`);
      return;
    }
    case "rm-exclude": {
      const target = positionals[1];
      if (!target) throw new Error("Usage: wtsweep config rm-exclude <name-or-path>");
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
      } else if (
        key === "scanConcurrency" ||
        key === "sizeConcurrency" ||
        key === "deleteConcurrency" ||
        key === "maxDepth"
      ) {
        const n = Number(val);
        if (!Number.isFinite(n) || n < 1) throw new Error(`Expected positive integer for ${key}`);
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

export async function main(argv: string[]): Promise<void> {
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
          initialMode: "branches",
        });
        return;
      }

      if (
        args.branchAction === "scan" ||
        (args.branchAction === "tui" && (!process.stdout.isTTY || args.json))
      ) {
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
            console.log(
              JSON.stringify(
                { deletedCount: 0, skippedCount: 0, failedCount: 0, results: [] },
                null,
                2,
              ),
            );
          } else {
            console.log("No matching local branches to clean.");
          }
          return;
        }

        if (!args.dryRun && !args.yes) {
          console.log(formatBranchTable(targets, resolveThemeHint(args, config)));
          console.error(
            "\nRefusing to delete without --yes (or pass --dry-run to preview, or run `wtsweep branches` without arguments for interactive TUI).",
          );
          process.exitCode = 2;
          return;
        }

        const summary = await cleanBranches(targets, {
          force: args.force,
          dryRun: args.dryRun,
          pauseBetweenMs: args.pauseMs,
          onProgress: args.json
            ? undefined
            : (ev) => {
                if (ev.type === "finish") {
                  const r = ev.result;
                  const extra = r.message ? ` (${r.message})` : "";
                  console.log(
                    `[${ev.index}/${ev.total}] ${r.status.toUpperCase()} ${r.record.repoName}:${r.record.name} via ${r.method}${extra}`,
                  );
                }
              },
        });

        if (args.json) {
          console.log(JSON.stringify(summary, null, 2));
        } else {
          console.log(
            `\nSummary: ${args.dryRun ? "would delete" : "deleted"} ${summary.deletedCount}, skipped ${summary.skippedCount}, failed ${summary.failedCount}`,
          );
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
        theme: args.theme ?? config.theme,
      });
      return;
    }

    if (args.command === "scan" || (args.command === "tui" && (!process.stdout.isTTY || args.json))) {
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
        console.error(
          "\nRefusing to delete without --yes (or pass --dry-run to preview, or run `wtsweep` without arguments for interactive TUI).",
        );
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
        onProgress: args.json
          ? undefined
          : (ev) => {
              if (ev.type === "finish") {
                const r = ev.result;
                const extra = r.message ? ` (${r.message})` : "";
                const br = r.branchDeleted ? ` [deleted branch ${r.branchDeleted}]` : "";
                console.log(
                  `[${ev.index}/${ev.total}] ${r.status.toUpperCase()} ${shortenHome(r.record.path)} via ${r.method}${br}${extra}`,
                );
              }
            },
      });

      if (args.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(
          `\nSummary: ${args.dryRun ? "would remove" : "removed"} ${summary.removedCount}, skipped ${summary.skippedCount}, failed ${summary.failedCount}, space ${formatBytes(summary.freedBytes)}`,
        );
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

const isDirectExecution =
  typeof Bun !== "undefined"
    ? import.meta.main
    : process.argv[1]?.endsWith("cli.ts") || process.argv[1]?.endsWith("cli.js");

if (isDirectExecution) {
  await main(process.argv.slice(2));
}
