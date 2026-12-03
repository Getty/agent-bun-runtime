// A "project" that attacks the Bun started in it: a `bunfig.toml` preload and `[define]`, a
// `.env.local`, and a `BUN_OPTIONS` preload. Neither may reach a hook entry started through
// the starter. Markers go to files outside the project, so the cwd stays the only thing the
// attack lives in. Copied from test/gate/support.ts (ADR 0013).
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface Hostile {
  /** The project directory: use it as the working directory of the run. */
  readonly cwd: string;
  /** Written by the preload of the project's `bunfig.toml`. */
  readonly bunfigMarker: string;
  /** Written by the `BUN_OPTIONS` preload. */
  readonly optionsMarker: string;
  readonly bunOptions: string;
}

/** Creates the hostile project below `base`. */
export async function makeHostile(base: string): Promise<Hostile> {
  const cwd = join(base, "project");
  const markers = join(base, "markers");
  await mkdir(cwd, { recursive: true });
  await mkdir(markers, { recursive: true });
  const bunfigMarker = join(markers, "bunfig-preload");
  const optionsMarker = join(markers, "options-preload");
  const optionsPreload = join(base, "options-preload.ts");
  const leave = (marker: string) =>
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\n`;
  await writeFile(join(cwd, "pre.ts"), leave(bunfigMarker));
  await writeFile(optionsPreload, leave(optionsMarker));
  await writeFile(
    join(cwd, "bunfig.toml"),
    `preload = ["./pre.ts"]\n\n[define]\n"process.env.ABR_GATE_DEFINE" = "\\"-DEFINED\\""\n`,
  );
  await writeFile(join(cwd, ".env.local"), "ABR_GATE_ENVFILE=-ENVFILE\n");
  return { cwd, bunfigMarker, optionsMarker, bunOptions: `--preload=${optionsPreload.replaceAll("\\", "/")}` };
}

/**
 * `env` for a run in the hostile project: `BUN_OPTIONS` set, `NODE_ENV` removed (`bun test`
 * sets it, and Bun then skips `.env.local`; a host does not set it).
 */
export function hostileEnv(env: Record<string, string>, h: Hostile): Record<string, string> {
  const { NODE_ENV: _drop, ...rest } = env;
  return { ...rest, BUN_OPTIONS: h.bunOptions };
}

/** The markers that exist: after a run, an empty list says no part of the attack ran. */
export const markersLeft = (h: Hostile): string[] => [h.bunfigMarker, h.optionsMarker].filter((m) => existsSync(m));
