# wtsweep (`wts`)

Scan, inspect, and safely clean hidden and forgotten `git worktree` directories scattered across your machine — without spiking CPU or disk I/O.

AI coding tools and local workflows often leave behind worktrees in hidden folders (`.claude/`, `.codex/`, `.cursor/`, `.paseo/`, `/tmp`, etc.) as well as stale `.git/worktrees/*` metadata after directories are deleted. `wtsweep` finds them all, classifies their risk, and lets you sweep them interactively or from scripts.

---

## Key Features

- **Universal Bidirectional Discovery**
  - Traverses `$HOME` and `os.tmpdir()` (customizable via `--root` or config) while skipping heavy OS/build directories (`Library`, `node_modules`, `.cache`, `target`, `.Trash`, etc.) and **still inspecting hidden user dot-directories**.
  - Reverse-inspects `.git/worktrees/*/gitdir` in every discovered repository to catch worktrees outside default scan roots as well as missing/prunable entries.
  - Ignores git submodules (`*/modules/*`) and classifies **linked**, **prunable**, **orphan** (main repository deleted), and **locked** worktrees.
- **Safety Tiers & Guardrails**
  - **Safe (`● safe`)**: `prunable` metadata or clean & merged into the repository's default branch.
  - **Caution (`◐ warn`)**: clean but unmerged, ahead of upstream/base, or `orphan` directories.
  - **Danger (`▲ risk`)**: uncommitted changes (`dirty`) or `locked`. Never auto-selected; requires typing `FORCE` in the TUI or passing `--force` in the CLI.
- **Low-CPU, Gentle Execution**
  - Runs background git & `du` processes with `nice -n 15` on POSIX.
  - Aborts background disk sizing as soon as cleanup starts.
  - Deletes sequentially (`concurrency = 1`) with event-loop yield pacing, uses O(1) atomic `rename()` to Trash when `--trash` is enabled on the same filesystem, and batches `git worktree prune` once per repository.
- **Interactive TUI with Dark & Light Theme Support**
  - Full-width cursor highlight bar, live disk-size updates, middle-truncated paths, and bottom Inspector pane.
  - Auto-detects terminal background via OSC 11 / `COLORFGBG`, or toggle live with `c` / `--theme light|dark|auto`.
- **Zero Runtime Dependencies**
  - Runs directly on **Node.js >= 20** or **Bun**, and ships as standalone prebuilt binaries.

---

## Installation

### Option 1: Download Prebuilt Binary (No Node/Bun required)

Download the archive for your platform from the [GitHub Releases](https://github.com/h11g/wtsweep/releases):

- `wtsweep-darwin-arm64.tar.gz` — macOS Apple Silicon (M1/M2/M3/M4)
- `wtsweep-darwin-x64.tar.gz` — macOS Intel
- `wtsweep-linux-x64.tar.gz` — Linux x86_64
- `wtsweep-linux-arm64.tar.gz` — Linux ARM64

Each release also ships `checksums.txt` (SHA-256).

```bash
# Pick your platform: darwin-arm64 | darwin-x64 | linux-x64 | linux-arm64
PLATFORM=darwin-arm64
curl -fsSLO "https://github.com/h11g/wtsweep/releases/latest/download/wtsweep-$PLATFORM.tar.gz"
curl -fsSLO "https://github.com/h11g/wtsweep/releases/latest/download/checksums.txt"
shasum -a 256 --ignore-missing -c checksums.txt

tar -xzf "wtsweep-$PLATFORM.tar.gz"
chmod +x wtsweep
# macOS Gatekeeper (only needed if downloaded via browser):
xattr -d com.apple.quarantine ./wtsweep 2>/dev/null || true
sudo mv wtsweep /usr/local/bin/
wtsweep --version
```

### Option 2: Install / Run via Node.js (>= 20) or Bun

```bash
# Run directly without installing
npx github:h11g/wtsweep
# or with Bun
bunx github:h11g/wtsweep

# Install globally (`wtsweep` and `wts`)
npm install -g github:h11g/wtsweep
```

---

## Usage

### Interactive TUI (default)

```bash
wtsweep
# or short alias
wts
```

| Key | Action |
| --- | --- |
| `↑` / `↓` or `j` / `k` | Move cursor |
| `PgUp` / `PgDn` | Move cursor by 10 rows |
| `g` / `G` or `Home` / `End` | Jump to top / bottom |
| `Space` | Toggle selection on current row (or commit active range) |
| `v` | Start / commit visual range selection (`Esc` cancels) |
| `J` / `K` or `Shift+↑` / `Shift+↓` | Select & step down / up continuously |
| `a` | Select all **safe** visible items (never auto-selects dirty/locked/unmerged) |
| `V` or `Ctrl+a` | Select or deselect **all** visible items |
| `m` | Select or deselect all visible items in the current repo |
| `i` | Invert selection in current view |
| `A` | Clear all selections |
| `f` | Cycle filter (`all`, `safe`, `caution`, `danger`, `dirty`, `prunable`, `orphan`) |
| `s` | Cycle sort (`safety`, `size`, `age`, `repo`, `path`) |
| `/` | Live search by path, repo, branch, or source hint (`Esc` to clear) |
| `t` | Toggle Trash mode (`--trash`) |
| `b` | Toggle deleting merged local branches (`git branch -d`) |
| `c` | Toggle `dark` / `light` color theme |
| `r` | Rescan |
| `Enter`, `d`, or `Del` | Review & confirm cleanup (targets selection, visual range, or current row) |
| `?` | Show keyboard shortcuts overlay |
| `q` | Quit |

### Non-Interactive CLI

```bash
# Scan and print table (skip disk size for instant output)
wtsweep scan --no-size

# Scan specific root(s) as JSON
wtsweep scan --root ~/Projects --root /tmp --json

# Preview cleaning safe worktrees older than 14 days
wtsweep clean --only-safe --older-than 14d --dry-run

# Clean safe worktrees to OS Trash and delete merged local branches
wtsweep clean --only-safe --trash --delete-branches --yes

# Clean only stale `.git/worktrees` metadata where the folder is already gone
wtsweep clean --filter prunable --yes
```

### Configuration (`~/.config/wtsweep/config.json`)

```bash
wtsweep config path                     # print config file location
wtsweep config show
wtsweep config add-root /Volumes/Work   # rm-root to undo
wtsweep config add-exclude archive      # rm-exclude to undo
wtsweep config set theme light          # auto | dark | light
wtsweep config set defaultTrash true
```

| Key | Default | Description |
| --- | --- | --- |
| `roots` | `[]` (`$HOME` + temp dir) | Scan roots used when no `--root` is passed |
| `excludes` | `[]` | Extra directory names or path prefixes to skip |
| `theme` | `auto` | `auto \| dark \| light` |
| `defaultTrash` | `false` | Move to Trash instead of deleting |
| `defaultDeleteBranches` | `false` | Delete merged local branches after cleanup |
| `scanConcurrency` | `4` | Parallel git inspections (1–16) |
| `sizeConcurrency` | `2` | Parallel `du` processes (1–8) |
| `deleteConcurrency` | `1` | Parallel deletions (1–4) |
| `maxDepth` | `12` | Max traversal depth (2–32) |

---

## CLI Options

| Flag | Description |
| --- | --- |
| `-r, --root <dir>` | Scan root directory (repeatable; overrides default `$HOME` + temp roots) |
| `-x, --exclude <name-or-path>` | Extra directory name or path prefix to skip (repeatable) |
| `--max-depth <n>` | Max directory traversal depth (default: `12`) |
| `--no-size` | Skip disk usage estimation for faster scans |
| `--filter <mode>` | `all \| safe \| caution \| danger \| dirty \| prunable \| orphan` |
| `--sort <field>` | `safety \| size \| age \| repo \| path` |
| `--theme <mode>` | `auto \| dark \| light` (default: `auto`) |
| `-m, --match <text>` | Case-insensitive substring filter |
| `--older-than <duration>` | Filter by age (`12h`, `7d`, `2w`, etc.) |
| `--only-safe` | Shorthand for `--filter safe` |
| `--trash` | Move directories to OS Trash (`O(1)` atomic rename on same filesystem; macOS/Linux) |
| `--delete-branches` | Delete merged local branches after pruning (`git branch -d`) |
| `-f, --force` | Allow deleting `dirty` or `locked` worktrees |
| `-n, --dry-run` | Preview planned cleanup without modifying disk |
| `-y, --yes` | Confirm non-interactive cleanup |
| `--pause-ms <ms>` | Pause between deletions in ms (default: `50`) |
| `--json` | Output structured JSON |

---

## Development

```bash
bun install            # Install dev dependencies (TypeScript + type definitions)
bun run typecheck      # Type-check src/ and tests/
bun test               # Run test suite
bun run build          # Build Node-compatible bundle (dist/cli.js)
bun run build:bin      # Compile standalone binary (dist/wtsweep)
```

`dist/cli.js` is committed so `npx github:h11g/wtsweep` works without a build step. Rebuild it before committing source changes.

### Releasing

Pushing a `v*` tag runs [`.github/workflows/release.yml`](.github/workflows/release.yml): it runs the tests, cross-compiles binaries for all four platforms, and publishes a GitHub Release with the archives and `checksums.txt`.

```bash
git tag v1.0.0
git push origin v1.0.0
```

## License

MIT
