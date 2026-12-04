import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WtsweepConfig } from "./types.js";

export const DEFAULT_EXCLUDE_DIR_NAMES = new Set<string>([
  // OS & user heavy non-code directories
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
  // Package manager, cache, and build artifact directories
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
  "go",
]);

export const DEFAULT_CONFIG: WtsweepConfig = {
  roots: [],
  excludes: [],
  defaultTrash: false,
  defaultDeleteBranches: false,
  theme: "auto",
  scanConcurrency: 4,
  sizeConcurrency: 2,
  deleteConcurrency: 1,
  maxDepth: 12,
};

export function getHomeDir(): string {
  const envHome = process.env.HOME || process.env.USERPROFILE;
  return envHome && envHome.trim().length > 0 ? envHome : os.homedir();
}

export function getConfigPath(): string {
  const xdgConfig = process.env.XDG_CONFIG_HOME;
  const base = xdgConfig && xdgConfig.trim().length > 0
    ? xdgConfig
    : path.join(getHomeDir(), ".config");
  return path.join(base, "wtsweep", "config.json");
}

export function getDefaultScanRoots(): string[] {
  const candidates = [getHomeDir(), os.tmpdir()];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const dir of candidates) {
    if (!dir) continue;
    const resolved = path.resolve(dir);
    if (!seen.has(resolved) && existsSync(resolved)) {
      seen.add(resolved);
      unique.push(resolved);
    }
  }
  return unique;
}

export function loadConfig(configPath = getConfigPath()): WtsweepConfig {
  try {
    if (!existsSync(configPath)) {
      return { ...DEFAULT_CONFIG };
    }
    const raw = readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<WtsweepConfig>;
    return {
      roots: Array.isArray(parsed.roots)
        ? parsed.roots.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : [],
      excludes: Array.isArray(parsed.excludes)
        ? parsed.excludes.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : [],
      defaultTrash: typeof parsed.defaultTrash === "boolean" ? parsed.defaultTrash : DEFAULT_CONFIG.defaultTrash,
      defaultDeleteBranches:
        typeof parsed.defaultDeleteBranches === "boolean"
          ? parsed.defaultDeleteBranches
          : DEFAULT_CONFIG.defaultDeleteBranches,
      theme:
        parsed.theme === "dark" || parsed.theme === "light" || parsed.theme === "auto"
          ? parsed.theme
          : DEFAULT_CONFIG.theme,
      scanConcurrency: clampInt(parsed.scanConcurrency, 1, 16, DEFAULT_CONFIG.scanConcurrency),
      sizeConcurrency: clampInt(parsed.sizeConcurrency, 1, 8, DEFAULT_CONFIG.sizeConcurrency),
      deleteConcurrency: clampInt(parsed.deleteConcurrency, 1, 4, DEFAULT_CONFIG.deleteConcurrency),
      maxDepth: clampInt(parsed.maxDepth, 2, 32, DEFAULT_CONFIG.maxDepth),
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(config: WtsweepConfig, configPath = getConfigPath()): void {
  const dir = path.dirname(configPath);
  mkdirSync(dir, { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

export function resolveEffectiveRoots(
  cliRoots: string[],
  config: WtsweepConfig,
): string[] {
  const raw = cliRoots.length > 0
    ? cliRoots
    : config.roots.length > 0
      ? [...getDefaultScanRoots(), ...config.roots]
      : getDefaultScanRoots();

  const seen = new Set<string>();
  const resolvedList: string[] = [];
  for (const r of raw) {
    const expanded = expandHome(r);
    const abs = path.resolve(expanded);
    if (!seen.has(abs)) {
      seen.add(abs);
      resolvedList.push(abs);
    }
  }
  return resolvedList;
}

export function expandHome(inputPath: string): string {
  if (inputPath === "~") return getHomeDir();
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(getHomeDir(), inputPath.slice(2));
  }
  return inputPath;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  return Math.min(max, Math.max(min, rounded));
}
