// The isolated environment of a test: where a run may write, what it may inherit, and the
// cleanup list. Copied from bootstrap/test/lib/harness.ts (ADR 0013).
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import type { Sandbox } from "./sandbox.js";

export const IS_WIN = process.platform === "win32";

// Cleanup is the test file's own job: importing this module registers no hook. A hook
// registered at import time attaches to the first test file that imports the module and
// leaves every other file's sandboxes behind. A test file that makes sandboxes calls
// `afterEach(cleanupAll)` at its top level.
const cleanups: Array<() => Promise<void> | void> = [];

/** Registers `fn` to run, last in first out, at the next {@link cleanupAll}. */
export function track(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

/** Runs and empties the cleanup list; a failing cleanup is a warning, not an error. */
export async function cleanupAll(): Promise<void> {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    try {
      await fn();
    } catch (error) {
      console.warn(`[getty-bun-testing] cleanup failed: ${error}`);
    }
  }
}

/** Removes a tree, retrying where Windows still holds a file. */
export async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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
