import { spawn } from "node:child_process";

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  lowPriority?: boolean;
  env?: Record<string, string | undefined>;
}

const IS_POSIX = process.platform !== "win32";

/**
 * Runs a subprocess with optional low CPU priority (`nice -n 15` on POSIX),
 * timeout, and AbortSignal cancellation so background scans/deletes do not
 * starve interactive system responsiveness.
 */
export function execCommand(
  command: string,
  args: string[],
  options: ExecOptions = {},
): Promise<ExecResult> {
  const {
    cwd,
    timeoutMs = 15_000,
    signal,
    lowPriority = true,
    env,
  } = options;

  if (signal?.aborted) {
    return Promise.resolve({
      exitCode: -1,
      stdout: "",
      stderr: "Aborted",
      timedOut: false,
      aborted: true,
    });
  }

  return new Promise((resolve) => {
    const finalCmd = lowPriority && IS_POSIX ? "nice" : command;
    const finalArgs = lowPriority && IS_POSIX ? ["-n", "15", command, ...args] : args;

    const child = spawn(finalCmd, finalArgs, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        ...env,
      },
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted,
      });
    };

    const killChild = () => {
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          try {
            if (!child.killed) child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }, 500).unref();
      } catch {
        // ignore
      }
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            killChild();
          }, timeoutMs)
        : undefined;
    timer?.unref();

    const onAbort = () => {
      aborted = true;
      killChild();
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      stderrChunks.push(Buffer.from(err.message));
      finish(1);
    });

    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const limit = Math.max(1, Math.trunc(concurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      if (signal?.aborted) return;
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export function yieldToEventLoop(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
