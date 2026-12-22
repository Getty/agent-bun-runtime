// Spawning a process for a test: bounded in time, stdout and stderr captured, the process
// tree ended on Windows. Copied from bootstrap/test/lib/harness.ts (ADR 0013): the
// bootstrap suite runs before the SDK exists and does not import this file.
import { join } from "node:path";

const IS_WIN = process.platform === "win32";

export interface RunResult {
  readonly code: number | null;
  readonly stdout: Uint8Array;
  /** stdout decoded as UTF-8 */
  readonly out: string;
  /** stderr decoded as UTF-8 */
  readonly err: string;
  readonly ms: number;
  readonly timedOut: boolean;
}

/** The part of a spawned process {@link killTree} needs. */
export interface KillableProcess {
  readonly pid: number;
  kill(): void;
  /** Required: a caller passing only `{ pid, kill }` must not count as alive. */
  readonly exitCode: number | null;
  readonly signalCode: unknown;
}

/**
 * Ends a process this test spawned. On Windows the whole tree goes (`taskkill /T /F /PID`):
 * a native child can outlive a killed shell and hold files, which made a sandbox cleanup
 * fail with EBUSY. taskkill runs only while Bun still holds the process handle (exit code
 * and signal code both null), so a recycled PID is never hit; it is called by absolute
 * path. POSIX keeps the plain kill.
 */
export function killTree(proc: KillableProcess): void {
  const alive = proc.exitCode === null && proc.signalCode === null;
  if (IS_WIN && alive) {
    try {
      const root = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
      const r = Bun.spawnSync({
        cmd: [join(root, "System32", "taskkill.exe"), "/T", "/F", "/PID", String(proc.pid)],
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
      console.warn(`[killTree] taskkill /T /F /PID ${proc.pid}: exit ${r.exitCode}`);
    } catch (error) {
      console.warn(`[killTree] taskkill could not run: ${error}`);
    }
  }
  try {
    proc.kill();
  } catch {
    // already gone
  }
}

export interface RunOptions {
  /** The whole environment of the child; nothing is inherited. */
  readonly env: Record<string, string>;
  readonly cwd?: string;
  readonly stdin?: Uint8Array | string;
  /** stdin is a pipe that is closed at once (not the null device, not a buffer). */
  readonly closePipe?: boolean;
  /**
   * Write `stdin`, flush, and keep the pipe open until the process has exited: how a host
   * behaves, which does not close a hook's stdin. The pipe is closed afterwards.
   */
  readonly keepStdinOpen?: boolean;
  /** Bun.spawn `windowsHide`: no window, the child still gets a console. */
  readonly windowsHide?: boolean;
  /** Bun.spawn `detached`: on Windows no console at all. */
  readonly detached?: boolean;
  /** Default 90 s; the process (and on Windows its tree) is killed when it runs out. */
  readonly timeoutMs?: number;
}

/** Runs `cmd` to its end, or to `timeoutMs`; never throws for a non-zero exit. */
export async function run(cmd: string[], o: RunOptions): Promise<RunResult> {
  const t0 = performance.now();
  const input = o.stdin === undefined ? undefined : typeof o.stdin === "string" ? Buffer.from(o.stdin) : Buffer.from(o.stdin);
  const pipe = o.closePipe === true || o.keepStdinOpen === true;
  const proc = Bun.spawn({
    cmd,
    env: o.env,
    ...(o.cwd === undefined ? {} : { cwd: o.cwd }),
    stdin: pipe ? "pipe" : input === undefined ? "ignore" : input,
    stdout: "pipe",
    stderr: "pipe",
    ...(o.windowsHide === true ? ({ windowsHide: true } as object) : {}),
    ...(o.detached === true ? { detached: true } : {}),
  });
  const stdinPipe = pipe ? (proc.stdin as unknown as { write(chunk: Uint8Array): unknown; flush(): unknown; end(): unknown }) : undefined;
  if (stdinPipe !== undefined) {
    try {
      if (o.keepStdinOpen === true && input !== undefined) {
        stdinPipe.write(input);
        await stdinPipe.flush();
      }
      if (o.keepStdinOpen !== true) stdinPipe.end();
    } catch {
      // the child ended before it read everything (an oversized input); judged by the caller
    }
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(proc); // only the process this call started (and its children on Windows)
  }, o.timeoutMs ?? 90_000);
  const outP = new Response(proc.stdout).arrayBuffer();
  const errP = new Response(proc.stderr).arrayBuffer();
  await proc.exited;
  clearTimeout(timer);
  if (o.keepStdinOpen === true) {
    try {
      stdinPipe?.end();
    } catch {
      // the pipe is already gone
    }
  }
  // A grandchild that holds the pipes open must not hang the test.
  const both = await Promise.race([Promise.all([outP, errP]), Bun.sleep(5000).then(() => null)]);
  const stdout = both === null ? new Uint8Array() : new Uint8Array(both[0]);
  const decoder = new TextDecoder();
  return {
    code: proc.exitCode,
    stdout,
    out: decoder.decode(stdout),
    err: both === null ? "" : decoder.decode(both[1]),
    ms: performance.now() - t0,
    timedOut,
  };
}
