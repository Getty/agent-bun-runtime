// Helpers of the launcher tests (ADR 0017, k106): the generated installers run into a sandbox's
// GETTY_HOME. No cleanup is registered here: launcher.test.ts and install.test.ts clean up in
// their own afterAll. Nothing here touches the real ~/.getty, ~/.local/bin, a shell startup
// file or the real HKCU\Environment: HOME, USERPROFILE and GETTY_HOME are the sandbox's, and
// install.ps1 always gets GETTY_BUN_TEST_PATH_KEY (a key of its own under HKCU).
//
// GETTY_BUN_TEST_INSTALL_SH / GETTY_BUN_TEST_INSTALL_PS1 name another installer (a mutated copy
// in a temp directory), which is how a test is shown to fail; unset, the repository's are used.

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { IS_WIN, REPO, STARTER, run, type RunResult, type Sandbox } from "./harness";

export const INSTALL_SH = process.env.GETTY_BUN_TEST_INSTALL_SH || join(REPO, "install.sh");
export const INSTALL_PS1 = process.env.GETTY_BUN_TEST_INSTALL_PS1 || join(REPO, "install.ps1");
/** bootstrap/render-launcher.ts, or a mutated copy named by GETTY_BUN_TEST_RENDER_LAUNCHER (showing a test fails). */
export const RENDER_LAUNCHER = process.env.GETTY_BUN_TEST_RENDER_LAUNCHER || join(REPO, "bootstrap", "render-launcher.ts");
/** package.json's version: the release the generated launcher names in `--version`. */
export const RELEASE: string = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version;
/** The usage text of the launcher (ADR 0017); a failure prints it behind `getty-bun: `. */
export const USAGE = "usage: getty-bun <file> [args...] | status | ensure | --version | --help";

/** <GETTY_HOME>/bin of a sandbox. */
export const binDir = (sb: Sandbox) => join(sb.home, "bin");
/** The file a bare `getty-bun` runs from a PATH entry: the sh launcher, on Windows the .cmd. */
export const launcherPath = (sb: Sandbox) => join(binDir(sb), IS_WIN ? "getty-bun.cmd" : "getty-bun");

/** The sandbox's PATH with `dirs` in front. */
export const pathWith = (sb: Sandbox, dirs: string[]) => [...dirs, sb.env.PATH ?? ""].join(delimiter);

/** The environment of a launcher call: the sandbox's, with <GETTY_HOME>/bin first on PATH. */
export function launcherEnv(sb: Sandbox, extra: Record<string, string> = {}): Record<string, string> {
  return { ...sb.env, PATH: pathWith(sb, [binDir(sb)]), ...extra };
}

/** sb.env with `env` applied; a null value removes the variable. */
export function envWith(sb: Sandbox, env: Record<string, string | null> = {}): Record<string, string> {
  const out: Record<string, string> = { ...sb.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** `curl ... | sh`: install.sh is the stdin of a plain `sh`. */
export async function installSh(
  sb: Sandbox,
  o: { env?: Record<string, string | null>; script?: Uint8Array } = {},
): Promise<RunResult> {
  if (IS_WIN) throw new Error("install.sh is not run on Windows legs");
  return run(["sh"], {
    env: envWith(sb, o.env),
    cwd: sb.cwd,
    stdin: o.script ?? (await readFile(INSTALL_SH)),
    timeoutMs: 60_000,
  });
}

/** The PowerShell flags of the suite's calls. */
export const PS_FLAGS = ["-NoLogo", "-NoProfile", "-NonInteractive"];

/** install.ps1 as a script (`-File`), under the leg's PowerShell, editing HKCU\<pathKey> instead of HKCU\Environment. */
export async function installPs1(
  sb: Sandbox,
  pathKey: string,
  o: { env?: Record<string, string | null> } = {},
): Promise<RunResult> {
  if (!IS_WIN) throw new Error("install.ps1 is run on Windows legs only");
  if (!pathKey.startsWith("Software\\GettyBunTest")) throw new Error(`refusing a registry key outside Software\\GettyBunTest: ${pathKey}`);
  return run([STARTER, ...PS_FLAGS, "-ExecutionPolicy", "Bypass", "-File", INSTALL_PS1], {
    env: envWith(sb, { GETTY_BUN_TEST_PATH_KEY: pathKey, ...(o.env ?? {}) }),
    cwd: sb.cwd,
    timeoutMs: 120_000,
  });
}

/** The leg's installer; a registry key is only used on Windows. */
export async function installLauncher(sb: Sandbox, pathKey: string): Promise<RunResult> {
  const r = IS_WIN ? await installPs1(sb, pathKey) : await installSh(sb);
  if (r.code !== 0) throw new Error(`the installer exited ${r.code}: stdout ${JSON.stringify(r.out)}, stderr ${JSON.stringify(r.err)}`);
  return r;
}

// ---------------------------------------------------------------------------------------
// the registry keys of the Windows tests: one root per test file, under HKCU\Software, removed
// by that file's afterAll (never anything outside the root)

export function newKeyRoot(label: string): string {
  return `Software\\GettyBunTest-${label}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
}

/** `reg.exe delete` of the root and everything below it; returns reg.exe's exit code (1: nothing there). */
export async function deleteKeyRoot(root: string): Promise<number | null> {
  if (!IS_WIN) return null;
  if (!/^Software\\GettyBunTest-[\w-]+$/.test(root)) throw new Error(`refusing to delete the registry key ${root}`);
  const sysRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";
  const r = Bun.spawnSync({ cmd: [join(sysRoot, "System32", "reg.exe"), "delete", `HKCU\\${root}`, "/f"], stdout: "ignore", stderr: "ignore" });
  return r.exitCode;
}
