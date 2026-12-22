// The isolated environment of a test: where a run may write, what it may inherit, and the
// cleanup list. Copied from bootstrap/test/lib/harness.ts (ADR 0013).
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import type { Sandbox } from "./sandbox.js";

export const IS_WIN = process.platform === "win32";

// Cleanup is the test file's own job: importing this module registers no hook. A hook
// registered at import time attaches to the first test file that imports the module and
// leaves every other file's sandboxes behind. A test file that makes sandboxes calls
// `afterEach(cleanupAll)` at its top level.
const cleanups: Array<(budget: WaitBudget) => Promise<void> | void> = [];

// All waiting for held files in one cleanupAll, however many trees it removes: Bun gives a
// hook 5 s, and a cleanup that outlasts it turns a warning into a failed test. The rest of
// the 5 s is for the removals themselves and the other tracked functions.
const WAIT_MS = 2000;
const RETRY = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]);

/** The waiting that is left, in ms; {@link removeTree} takes its waits from it. */
interface WaitBudget {
  left: number;
}

/** `remove` and `sleep` are for this package's tests. */
export interface RemoveTreeOptions {
  remove?: (path: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  budget?: WaitBudget;
}

/** Registers `fn` to run, last in first out, at the next {@link cleanupAll}. */
export function track(fn: () => Promise<void> | void): void {
  cleanups.push(() => fn());
}

/** Registers the removal of `path`; all trees of one {@link cleanupAll} share its wait budget. */
export function trackTree(path: string, options: RemoveTreeOptions = {}): void {
  cleanups.push((budget) => removeTree(path, { ...options, budget }));
}

/** Runs and empties the cleanup list; a failing cleanup is a warning, not an error. */
export async function cleanupAll(): Promise<void> {
  const budget: WaitBudget = { left: WAIT_MS };
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn(budget);
    } catch (error) {
      console.warn(`[getty-bun-testing] cleanup failed: ${error}`);
    }
  }
}

/**
 * Removes a tree, retrying where Windows still holds a file (a just-exited .exe, a scanner).
 * The loop is here because Bun 1.4.5 ignores `maxRetries` and `retryDelay` of `fs.rm` (k117).
 * It waits 100 ms, then 100 ms longer each time up to 500, until the budget is used up (2 s
 * unless the caller shares one); then it throws, naming the path, the error and what is left.
 */
export async function removeTree(path: string, options: RemoveTreeOptions = {}): Promise<void> {
  const remove = options.remove ?? ((p: string) => rm(p, { recursive: true, force: true }));
  const sleep = options.sleep ?? Bun.sleep;
  const budget = options.budget ?? { left: WAIT_MS };
  for (let attempt = 1; ; attempt++) {
    try {
      return await remove(path);
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException;
      if (code === undefined || !RETRY.has(code)) throw error;
      const wait = Math.min(100 * attempt, 500, budget.left);
      if (wait > 0) {
        budget.left -= wait;
        await sleep(wait);
        continue;
      }
      // Bun's error names only the top path; the list names the held file
      const left = await readdir(path, { recursive: true }).then(
        (names) => names.slice(0, 20).join(", "),
        (e: NodeJS.ErrnoException) => `not listable: ${e.code ?? e}`,
      );
      const text = `cannot remove ${path} (attempts: ${attempt}): ${message}; still there: ${left}`;
      throw Object.assign(new Error(text, { cause: error }), { code });
    }
  }
}

/** PATH without any directory that holds a bun (the running Bun's included). */
export function pathWithoutBun(): string {
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const ownDir = dirname(process.execPath);
  const norm = (p: string) => (IS_WIN ? p.toLowerCase() : p);
  return (process.env[key] ?? "")
    .split(delimiter)
    .filter((d) => d !== "")
    .filter((d) => norm(d) !== norm(ownDir))
    .filter((d) => !existsSync(join(d, "bun")) && !existsSync(join(d, "bun.exe")) && !existsSync(join(d, "bunx")))
    .join(delimiter);
}

/**
 * Where a run may write caches and temporary files: all inside `tmp`, so Bun's transpiler
 * cache (XDG_CACHE_HOME, else HOME; on Windows LOCALAPPDATA, TEMP) never reaches the
 * developer's real one.
 */
export function scopedDirs(tmp: string): Record<string, string> {
  const scratch = join(tmp, "scratch-tmp");
  return IS_WIN
    ? { LOCALAPPDATA: join(tmp, "local-appdata"), TEMP: scratch, TMP: scratch }
    : { XDG_CACHE_HOME: join(tmp, "xdg-cache"), TMPDIR: scratch };
}

/**
 * The environment of a run in the sandbox: the process environment without PATH,
 * `GETTY_*`, `CODEX_HOME`, `BUN_INSTALL` and the cache and temp variables, then PATH
 * without a Bun, `GETTY_HOME`, `HOME`, `USERPROFILE`, `CODEX_HOME` and the scoped dirs
 * inside the sandbox, `GETTY_BUN_MIRROR` when the sandbox has one, and `extra` on top.
 */
export function buildEnv(sb: Sandbox, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const u = k.toUpperCase();
    if (u === "PATH" || u.startsWith("GETTY_") || u === "CODEX_HOME" || u === "BUN_INSTALL") continue;
    if (u === "XDG_CACHE_HOME" || u === "LOCALAPPDATA" || u === "TEMP" || u === "TMP" || u === "TMPDIR") continue;
    env[k] = v;
  }
  env.PATH = pathWithoutBun();
  env.GETTY_HOME = sb.home;
  env.HOME = sb.userHome;
  env.USERPROFILE = sb.userHome;
  env.CODEX_HOME = join(sb.userHome, ".codex");
  Object.assign(env, scopedDirs(sb.tmp));
  if (sb.mirror !== null) env.GETTY_BUN_MIRROR = sb.mirror;
  return { ...env, ...extra };
}
