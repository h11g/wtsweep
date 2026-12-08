import { describe, expect, test } from "bun:test";
import { detectThemeFromEnv, getTuiPalette, parseOsc11Luminance } from "../src/theme.js";

describe("terminal theme detection and palettes", () => {
  test("parseOsc11Luminance distinguishes dark and light terminal backgrounds", () => {
    const white = parseOsc11Luminance("\x1b]11;rgb:ffff/ffff/ffff\x07");
    const solarizedLight = parseOsc11Luminance("\x1b]11;rgb:fdfd/f6f6/e3e3\x1b\\");
    const darkBg = parseOsc11Luminance("\x1b]11;rgb:1e1e/2020/2424\x07");

    expect(white).toBeCloseTo(1, 2);
    expect(solarizedLight).toBeGreaterThan(0.9);
    expect(darkBg).toBeLessThan(0.2);
    expect(parseOsc11Luminance("invalid")).toBeNull();
  });

  test("detectThemeFromEnv parses COLORFGBG and WTSWEEP_THEME", () => {
    expect(detectThemeFromEnv({ COLORFGBG: "0;15" })).toBe("light");
    expect(detectThemeFromEnv({ COLORFGBG: "0;7" })).toBe("light");
    expect(detectThemeFromEnv({ COLORFGBG: "15;0" })).toBe("dark");
    expect(detectThemeFromEnv({ COLORFGBG: "7;8" })).toBe("dark");
    expect(detectThemeFromEnv({ WTSWEEP_THEME: "light", COLORFGBG: "15;0" })).toBe("light");
    expect(detectThemeFromEnv({})).toBeNull();
  });

  test("dark and light palettes define distinct contrast tokens", () => {
    const dark = getTuiPalette("dark");
    const light = getTuiPalette("light");

    expect(dark.name).toBe("dark");
    expect(light.name).toBe("light");
    expect(dark.bgCursor).not.toBe(light.bgCursor);
    expect(dark.bgRange).not.toBe(light.bgRange);
    expect(dark.bgRange).not.toBe(dark.bgCursor);
    expect(light.bgRange).not.toBe(light.bgCursor);
    expect(dark.fgStrong).not.toBe(light.fgStrong);
    expect(dark.fgWarn).not.toBe(light.fgWarn);
    expect(dark.fgAccent).not.toBe(light.fgAccent);
  });
});
