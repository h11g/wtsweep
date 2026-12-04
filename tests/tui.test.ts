import { describe, expect, test } from "bun:test";
import { truncateMiddle } from "../src/format.js";
import { fitAnsiLine } from "../src/tui.js";

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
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
