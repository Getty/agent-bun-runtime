import type { Env } from "./context.js";

/**
 * The variables the starters take out of Bun's environment (or, for the transpiler cache,
 * overwrite) before Bun starts, and keep as `GETTY_BUN_ORIG_<name>` (ADR 0014).
 */
const CLEANED = [
  "BUN_OPTIONS",
  "BUN_INSPECT_PRELOAD",
  "BUN_INSPECT",
  "BUN_INSPECT_CONNECT_TO",
  "NODE_PATH",
  "NODE_COMPILE_CACHE",
  "BUN_INTERNAL_WEBVIEW_HOST",
  "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
] as const;

const SAVED_MARKER = "GETTY_BUN_ENV_SAVED";
const PREFIX = "GETTY_BUN_ORIG_";

/**
 * The environment the user had before the getty-bun starter cleaned it, for a process the
 * entry starts that must not run on Bun's cleaned environment (a `claude` or `codex` the
 * entry launches or `exec`s). Returns a new object; `env` is not changed.
 *
 * When the starter saved the user's values (`GETTY_BUN_ENV_SAVED=1`), each cleaned variable
 * gets its saved value back, and one the user had not set is removed (the starter sets
 * `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` for Bun, which the target must not inherit). The
 * `GETTY_BUN_ORIG_*` copies and the marker are dropped, so the target's own hooks run their
 * starter against the restored environment. Without the marker (the entry did not start
 * through a starter that saves, an older starter) the result is a plain copy of `env`.
 * Entries with an `undefined` value are left out.
 */
export function restoreUserEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) out[name] = value;
  }
  if (out[SAVED_MARKER] === undefined) return out;
  for (const name of CLEANED) {
    const saved = out[PREFIX + name];
    if (saved === undefined) delete out[name];
    else out[name] = saved;
    delete out[PREFIX + name];
  }
  delete out[SAVED_MARKER];
  return out;
}
