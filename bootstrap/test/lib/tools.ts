// A controlled PATH for the extractor tests (k77 and its follow-up): one directory of links
// to every command on the sandbox PATH except the archive extractors and the distribution's
// package tools, plus exactly the tools a test hands in. Without the package tools on it, a
// starter with no extractor cannot reach the distribution's mirror (apt-get download, dnf
// download) from a test.

import { mkdir, readdir, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { pathWithoutBun, type Sandbox } from "./harness";

/** The extractors the starter takes from PATH (busybox: for its unzip applet). */
export const CANDIDATES = ["unzip", "bsdtar", "python3", "busybox"];
/** The tools the starter fetches the distribution's unzip with: never linked from the real PATH. */
export const DISTRO_TOOLS = ["apt-get", "dpkg-deb", "dnf", "rpmkeys", "rpm2archive"];

/** The first executable file named `name` on the sandbox PATH (the harness PATH without Bun). */
export async function onPath(name: string): Promise<string | null> {
  for (const d of pathWithoutBun().split(":")) {
    if (d === "") continue;
    const p = join(d, name);
    try {
      const s = await stat(p);
      if (s.isFile() && (s.mode & 0o111) !== 0) return p;
    } catch {}
  }
  return null;
}

/**
 * A PATH of one directory: links to every command of the sandbox PATH (first one wins)
 * except the candidates, the distribution's package tools and `omit`, plus `extra` (link
 * name -> target). Returned as the env override.
 */
export async function onlyTools(
  sb: Sandbox,
  extra: Record<string, string>,
  omit: string[] = [],
): Promise<Record<string, string>> {
  const dir = join(sb.tmp, "tools");
  await mkdir(dir, { recursive: true });
  const seen = new Set<string>([...CANDIDATES, ...DISTRO_TOOLS, ...omit, ...Object.keys(extra)]);
  for (const d of sb.env.PATH!.split(":")) {
    if (d === "") continue;
    let names: string[];
    try {
      names = await readdir(d);
    } catch {
      continue;
    }
    for (const n of names) {
      if (seen.has(n)) continue;
      const p = join(d, n);
      try {
        const s = await stat(p);
        if (!s.isFile() || (s.mode & 0o111) === 0) continue;
      } catch {
        continue;
      }
      seen.add(n);
      await symlink(p, join(dir, n));
    }
  }
  for (const [name, target] of Object.entries(extra)) await symlink(target, join(dir, name));
  return { PATH: dir };
}
