import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDirs: string[] = [];
const projectRoot = path.resolve(import.meta.dir, "..");
const binEntry = path.join(projectRoot, "bin", "wtsweep.mjs");

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("CLI entry (Bun & Node compatibility)", () => {
  test("scan --json and clean --dry-run work identically under bun and node", () => {
    const sandbox = makeTempDir("wtsweep-cli-");
    const repo = path.join(sandbox, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(path.join(repo, "a.txt"), "1\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "init");

    const wt = path.join(sandbox, "wt-cli");
    git(repo, "worktree", "add", "-b", "feat/cli", wt);

    const xdgConfig = makeTempDir("wtsweep-cfg-");
    const env = { ...process.env, XDG_CONFIG_HOME: xdgConfig };

    const compiledBin = path.join(projectRoot, "dist", "wtsweep");
    const runs: Array<[string, string[]]> = [
      ["bun", [binEntry]],
      ["node", [binEntry]],
    ];
    // dist/wtsweep is gitignored; only exercised after `bun run build:bin`
    if (existsSync(compiledBin)) runs.push([compiledBin, []]);

    for (const [cmd, prefixArgs] of runs) {
      const scanOut = execFileSync(
        cmd,
        [...prefixArgs, "scan", "--root", sandbox, "--json", "--no-size"],
        { encoding: "utf8", env },
      );
      const parsed = JSON.parse(scanOut) as Array<{ path: string; safety: string }>;
      expect(parsed.length).toBe(1);
      expect(parsed[0].path).toBe(wt);
      expect(parsed[0].safety).toBe("safe");

      const dryOut = execFileSync(
        cmd,
        [...prefixArgs, "clean", "--root", sandbox, "--only-safe", "--dry-run", "--json", "--no-size"],
        { encoding: "utf8", env },
      );
      const dryParsed = JSON.parse(dryOut) as { removedCount: number };
      expect(dryParsed.removedCount).toBe(1);
    }
  }, 15_000);

  test("branches scan and clean subcommands work identically under bun and node", () => {
    const sandbox = makeTempDir("wtsweep-cli-br-");
    const repo = path.join(sandbox, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test User");
    writeFileSync(path.join(repo, "a.txt"), "1\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "init");

    git(repo, "branch", "feat/merged-cli");
    git(repo, "checkout", "-b", "feat/unmerged-cli");
    writeFileSync(path.join(repo, "b.txt"), "2\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "unmerged");
    git(repo, "checkout", "main");

    const xdgConfig = makeTempDir("wtsweep-cfg-br-");
    const env = { ...process.env, XDG_CONFIG_HOME: xdgConfig };

    const compiledBin = path.join(projectRoot, "dist", "wtsweep");
    const runs: Array<[string, string[]]> = [
      ["bun", [binEntry]],
      ["node", [binEntry]],
    ];
    if (existsSync(compiledBin)) runs.push([compiledBin, []]);

    for (const [cmd, prefixArgs] of runs) {
      const scanOut = execFileSync(
        cmd,
        [...prefixArgs, "branches", "scan", "--root", sandbox, "--json"],
        { encoding: "utf8", env },
      );
      const parsed = JSON.parse(scanOut) as Array<{ name: string; safety: string }>;
      expect(parsed.length).toBe(2);
      expect(parsed.find((b) => b.name === "feat/merged-cli")?.safety).toBe("safe");
      expect(parsed.find((b) => b.name === "feat/unmerged-cli")?.safety).toBe("danger");

      const dryOut = execFileSync(
        cmd,
        [...prefixArgs, "branches", "clean", "--root", sandbox, "--only-safe", "--dry-run", "--json"],
        { encoding: "utf8", env },
      );
      const dryParsed = JSON.parse(dryOut) as { deletedCount: number; skippedCount: number };
      expect(dryParsed.deletedCount).toBe(1);
      expect(dryParsed.skippedCount).toBe(0);
    }

    // Real clean via node on dist/cli.js
    const cleanOut = execFileSync(
      "node",
      [binEntry, "branches", "clean", "--root", sandbox, "--only-safe", "--yes", "--json"],
      { encoding: "utf8", env },
    );
    const cleanParsed = JSON.parse(cleanOut) as { deletedCount: number; failedCount: number };
    expect(cleanParsed.deletedCount).toBe(1);
    expect(cleanParsed.failedCount).toBe(0);
    const branches = git(repo, "branch", "--list");
    expect(branches).not.toContain("feat/merged-cli");
    expect(branches).toContain("feat/unmerged-cli");
  }, 15_000);
});
