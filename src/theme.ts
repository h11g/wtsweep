import type { ThemeMode } from "./types.js";

export type ResolvedTheme = "dark" | "light";

export interface TuiPalette {
  name: ResolvedTheme;
  reset: string;
  bold: string;
  dim: string;
  fgStrong: string;
  fgText: string;
  fgAccent: string;
  fgSafe: string;
  fgWarn: string;
  fgRisk: string;
  fgSearch: string;
  fgMuted: string;
  fgRule: string;
  bgCursor: string;
  bgRange: string;
}

const DARK_PALETTE: TuiPalette = {
  name: "dark",
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  fgStrong: "\x1b[38;5;255m",
  fgText: "\x1b[39m",
  fgAccent: "\x1b[38;5;81m",
  fgSafe: "\x1b[38;5;78m",
  fgWarn: "\x1b[38;5;221m",
  fgRisk: "\x1b[38;5;203m",
  fgSearch: "\x1b[38;5;141m",
  fgMuted: "\x1b[38;5;245m",
  fgRule: "\x1b[38;5;240m",
  bgCursor: "\x1b[48;5;237m",
  bgRange: "\x1b[48;5;235m",
};

const LIGHT_PALETTE: TuiPalette = {
  name: "light",
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  fgStrong: "\x1b[38;5;234m",
  fgText: "\x1b[39m",
  fgAccent: "\x1b[38;5;24m",
  fgSafe: "\x1b[38;5;28m",
  fgWarn: "\x1b[38;5;130m",
  fgRisk: "\x1b[38;5;160m",
  fgSearch: "\x1b[38;5;55m",
  fgMuted: "\x1b[38;5;241m",
  fgRule: "\x1b[38;5;250m",
  bgCursor: "\x1b[48;5;253m",
  bgRange: "\x1b[48;5;254m",
};

export function getTuiPalette(theme: ResolvedTheme): TuiPalette {
  return theme === "light" ? LIGHT_PALETTE : DARK_PALETTE;
}

/**
 * Parses an OSC 11 terminal background color reply (`\x1b]11;rgb:RRRR/GGGG/BBBB\x07`)
 * and returns relative sRGB luminance in [0, 1].
 */
export function parseOsc11Luminance(response: string): number | null {
  const match = /\]11;rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/.exec(
    response,
  );
  if (!match) return null;

  const normalizeChannel = (hex: string): number => {
    const maxVal = Math.pow(16, hex.length) - 1;
    return parseInt(hex, 16) / maxVal;
  };

  const r = normalizeChannel(match[1]);
  const g = normalizeChannel(match[2]);
  const b = normalizeChannel(match[3]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Detects dark vs light theme from standard environment hints (`COLORFGBG`, `WT_PROFILE_ID`, etc.).
 */
export function detectThemeFromEnv(
  env: Record<string, string | undefined> = process.env,
): ResolvedTheme | null {
  const override = env.WTSWEEP_THEME?.toLowerCase();
  if (override === "dark" || override === "light") {
    return override;
  }

  const colorFgBg = env.COLORFGBG;
  if (colorFgBg) {
    const parts = colorFgBg.split(";").map((p) => Number(p.trim()));
    const bg = parts[parts.length - 1];
    if (Number.isFinite(bg)) {
      // Standard 16-color palette: 7 (light gray) and 15 (white) are light backgrounds;
      // 0..6 and 8 (dark gray) are dark backgrounds.
      if (bg === 7 || bg === 15) return "light";
      if ((bg >= 0 && bg <= 6) || bg === 8) return "dark";
    }
  }

  return null;
}

/**
 * Probes the terminal's actual background color via OSC 11 when running in an interactive TTY,
 * falling back to `COLORFGBG` and finally `"dark"`.
 */
export async function resolveTerminalTheme(
  configured: ThemeMode,
  timeoutMs = 90,
): Promise<ResolvedTheme> {
  if (configured === "dark" || configured === "light") {
    return configured;
  }

  const envHint = detectThemeFromEnv();
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return envHint ?? "dark";
  }

  const oscResult = await queryOsc11Theme(timeoutMs);
  if (oscResult) return oscResult;

  return envHint ?? "dark";
}

function queryOsc11Theme(timeoutMs: number): Promise<ResolvedTheme | null> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    const wasRaw = process.stdin.isRaw;

    const finish = (theme: ResolvedTheme | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      try {
        process.stdin.setRawMode(Boolean(wasRaw));
      } catch {
        // ignore
      }
      if (!wasRaw) {
        process.stdin.pause();
      }
      resolve(theme);
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lum = parseOsc11Luminance(buffer);
      if (lum !== null) {
        finish(lum > 0.5 ? "light" : "dark");
        return;
      }
      if (buffer.includes("\x07") || buffer.includes("\x1b\\")) {
        finish(null);
      }
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    timer.unref();

    try {
      process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on("data", onData);
      process.stdout.write("\x1b]11;?\x07");
    } catch {
      finish(null);
    }
  });
}
