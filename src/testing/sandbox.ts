// An isolated place for a test run: its own HOME, GETTY_HOME and cache dirs under one fresh
// temporary directory. The consumer's plugin root is used where it is, never copied or
// rendered: a consumer has its starters rendered already, under `<root>/bootstrap/`.
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEnv, removeTree, scopedDirs, track } from "./env.js";

export interface Sandbox {
  /** The fresh temporary directory everything below lives in. */
  readonly tmp: string;
  /** `GETTY_HOME` (not created). */
  readonly home: string;
  /** `HOME` and `USERPROFILE`. */
  readonly userHome: string;
  /** The plugin root (holds `bootstrap/getty-bun.sh`); the one directory not inside `tmp`. */
  readonly root: string;
  /** The working directory of every call: deliberately not the plugin root. */
  readonly cwd: string;
  /** `GETTY_BUN_MIRROR`, or null for none. Change it with {@link useMirror}. */
  mirror: string | null;
  /** `SandboxOptions.extraEnv`, kept so a rebuilt environment still carries it. */
  readonly extraEnv: Record<string, string>;
  /** What {@link buildEnv} returns for this sandbox; rebuilt by {@link useMirror}. */
  env: Record<string, string>;
}

export interface SandboxOptions {
  /** The plugin root; its `bootstrap/` holds the starters under test. */
  readonly root: string;
  /** Mirror base URL (`GETTY_BUN_MIRROR`); default none. */
  readonly mirror?: string | null;
  /** Added to the environment of every run. */
  readonly extraEnv?: Record<string, string>;
}

/**
 * Makes a sandbox without registering its removal: the caller removes `tmp`. The conformance
 * suite uses it, so that its own sandbox is neither on the module's cleanup list (where a test
 * file's `afterEach(cleanupAll)` would remove it mid-suite) nor removed by it.
 */
export async function createSandbox(options: SandboxOptions): Promise<Sandbox> {
  // long names: 8.3 names such as RUNNER~1 are not what a path comparison expects
  const tmp = realpathSync.native(await mkdtemp(join(tmpdir(), "getty-bun-testing-")));
  const userHome = join(tmp, "user-home");
  const cwd = join(tmp, "cwd");
  await mkdir(userHome, { recursive: true });
  await mkdir(cwd, { recursive: true });
  for (const dir of Object.values(scopedDirs(tmp))) await mkdir(dir, { recursive: true });
  const sb: Sandbox = {
    tmp,
    home: join(tmp, "getty-home"),
    userHome,
    root: options.root,
    cwd,
    mirror: options.mirror ?? null,
    extraEnv: options.extraEnv ?? {},
    env: {},
  };
  sb.env = buildEnv(sb, sb.extraEnv);
  return sb;
}

/**
 * Makes a sandbox and registers its removal for {@link cleanupAll}, which removes every
 * sandbox and tracked function made through this module since its last run, including those
 * of other helpers in the same test run.
 */
export async function sandbox(options: SandboxOptions): Promise<Sandbox> {
  const sb = await createSandbox(options);
  track(() => removeTree(sb.tmp));
  return sb;
}

/** Points the sandbox at a mirror (after its server exists); `null` removes it. */
export function useMirror(sb: Sandbox, url: string | null): void {
  sb.mirror = url;
  sb.env = buildEnv(sb, sb.extraEnv);
}
