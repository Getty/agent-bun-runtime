// Calling the starter under test (`getty-bun.sh`, `getty-bun.ps1`) in a sandbox. Copied from
// bootstrap/test/lib/harness.ts (ADR 0013), with the plugin root as a parameter.
import { mkdir, symlink, writeFile, copyFile } from "node:fs/promises";
import * as nodePath from "node:path";
import { join } from "node:path";
import { IS_WIN } from "./env.js";
import { run, type RunResult } from "./run.js";
import type { Sandbox } from "./sandbox.js";

export type StarterKind = "sh" | "powershell" | "pwsh";

/**
 * The starter to test: `GETTY_BUN_TEST_STARTER` (`sh`, `powershell`, `pwsh`), read at the
 * call, else `powershell` on Windows and `sh` elsewhere. Throws for another value.
 */
export function starterKind(env: Record<string, string | undefined> = process.env): StarterKind {
  const v = (env.GETTY_BUN_TEST_STARTER ?? "").trim();
  if (v === "") return IS_WIN ? "powershell" : "sh";
  if (v === "sh" || v === "powershell" || v === "pwsh") return v;
  throw new Error(`GETTY_BUN_TEST_STARTER must be sh, powershell or pwsh, got "${v}"`);
}

/** The command that runs `<root>/bootstrap/getty-bun.sh` or `.ps1` with `args`. */
export function starterCmd(root: string, args: string[], kind: StarterKind = starterKind()): string[] {
  if (kind === "sh") return ["sh", join(root, "bootstrap", "getty-bun.sh"), ...args];
  return [
    kind,
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(root, "bootstrap", "getty-bun.ps1"),
    ...args,
  ];
}

export interface StarterOptions {
  readonly stdin?: Uint8Array | string;
  /** Keep stdin open until the starter has exited (see {@link RunOptions.keepStdinOpen}). */
  readonly keepStdinOpen?: boolean;
  /** Extra environment; a null value removes the variable. */
  readonly env?: Record<string, string | null>;
  /** Default 120 s. */
  readonly timeoutMs?: number;
  readonly kind?: StarterKind;
}

/**
 * The entry as the starter's `run` takes it: relative to the plugin root, written with "/".
 * Throws for a relative `entry`, one outside `root` and, on Windows, one on another drive
 * (`relative()` then returns an absolute path, which the starter would join to the root).
 * `path` is the path module whose rules apply; the default is the running platform's.
 */
export function entryForStarter(root: string, entry: string, path: Pick<typeof nodePath, "isAbsolute" | "relative"> = nodePath): string {
  if (!path.isAbsolute(entry)) throw new Error(`via "starter": the entry must be an absolute path, got ${entry}`);
  const rel = path.relative(root, entry).replaceAll("\\", "/");
  if (rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) {
    throw new Error(`via "starter": the entry ${entry} is outside the plugin root ${root}`);
  }
  return rel;
}

// The starter's own exit code is never 2; for these commands the exit code is the entry's.
const ENTRY_EXIT = new Set(["run", "run-ready", "run-mcp"]);

/**
 * Calls the starter in the sandbox, from `sb.cwd`. Throws when the call timed out, and, for
 * every command except `run`, `run-ready` and `run-mcp` (whose exit code is the entry's),
 * when it exited with 2. On Windows it refuses to run without `GETTY_HOME`, since the
 * PowerShell starter's default home does not follow a changed `USERPROFILE` (source-checked,
 * not measured).
 */
export async function starter(sb: Sandbox, args: string[], o: StarterOptions = {}): Promise<RunResult> {
  const env: Record<string, string> = { ...sb.env };
  for (const [k, v] of Object.entries(o.env ?? {})) {
    if (v === null) delete env[k];
    else env[k] = v;
  }
  if (IS_WIN && !env.GETTY_HOME) {
    throw new Error("refusing to run a starter on Windows without GETTY_HOME (it would touch the real ~/.getty)");
  }
  const r = await run(starterCmd(sb.root, args, o.kind), {
    env,
    cwd: sb.cwd,
    ...(o.stdin === undefined ? {} : { stdin: o.stdin }),
    ...(o.keepStdinOpen === true ? { keepStdinOpen: true } : {}),
    timeoutMs: o.timeoutMs ?? 120_000,
  });
  if (r.timedOut) throw new Error(`starter ${args.join(" ")} timed out after ${r.ms | 0} ms\nstderr: ${r.err}`);
  if (!ENTRY_EXIT.has(args[0] ?? "") && r.code === 2) {
    throw new Error(`starter ${args.join(" ")} exited 2 (a starter never exits 2)\nstderr: ${r.err}`);
  }
  return r;
}

export interface StatusJson {
  readonly pin: string;
  /** null on a platform the plugin does not declare (`state` is `undeclared`). */
  readonly target: string | null;
  readonly slot: string | null;
  readonly state: string;
}

/** `getty-bun status` as an object. */
export async function status(sb: Sandbox, o: StarterOptions = {}): Promise<StatusJson> {
  const r = await starter(sb, ["status"], o);
  if (r.code !== 0) throw new Error(`status exited ${r.code}: ${r.err}`);
  return JSON.parse(r.out) as StatusJson;
}

/**
 * Publishes a slot the starter calls ready, without a download: the slot path comes from
 * `status` (the starter owns the store layout, not this kit), its receipt names the pin's
 * version and the target, and `bin/bun` is the Bun running the test (a link on POSIX, a
 * copy on Windows). The starter's fast path reads the receipt's first lines and checks that
 * `bin/bun` is a non-empty executable; it never runs it. Returns the slot path.
 */
export async function readySlot(sb: Sandbox, o: StarterOptions = {}): Promise<string> {
  const { slot, target, pin, state } = await status(sb, o);
  if (slot === null || target === null) throw new Error(`readySlot: the starter names no slot for this host (state ${state})`);
  const bin = join(slot, "bin");
  await mkdir(bin, { recursive: true });
  const exe = join(bin, IS_WIN ? "bun.exe" : "bun");
  if (IS_WIN) await copyFile(process.execPath, exe);
  else await symlink(process.execPath, exe);
  await writeFile(join(slot, "receipt.json"), `{\n  "version": "${pin}",\n  "target": "${target}",\n  "test": true\n}\n`);
  return slot;
}
