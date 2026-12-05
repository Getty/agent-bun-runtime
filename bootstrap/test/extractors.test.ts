// The POSIX starter's archive extractor (card k77): getty-bun.sh lists and extracts Bun's
// zip with the first usable of Info-ZIP `unzip`, `bsdtar` and `python3` (its zipfile
// module). Each test runs the starter with a PATH that offers exactly one of them (or none):
// a directory of links to every command on the sandbox PATH except the candidates
// (`unzip`, `bsdtar`, `python3`, `busybox`), plus the one under test. A candidate this
// machine lacks skips its tests with the reason in the test name.
//
// Every extractor gets the same member check: the real archive installs, and an archive
// with an extra entry, a renamed or doubled member, a name with a line break, a `..` name
// or an absolute name is refused with one getty-bun line, nothing published.
//
// sh only: getty-bun.ps1 extracts with .NET's ZipFile and is not touched by this.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { archiveInfo, loadRealTable } from "./lib/table";
import { fileEntry, readZip, writeZip, type ZipEntry } from "./lib/zip";
import {
  REAL_VERSION,
  STARTER,
  archivePath,
  cleanupAll,
  exists,
  expectExit,
  failureLine,
  fixtureArchive,
  hostTargets,
  pathWithoutBun,
  publishedTargets,
  realRoutes,
  sandbox,
  sha256Hex,
  snapshot,
  stagingLeft,
  startServer,
  starter,
  status,
  tableForArchives,
  track,
  type Sandbox,
} from "./lib/harness";

setDefaultTimeout(300_000);
afterEach(cleanupAll); // this file removes its own sandboxes and servers

const CANDIDATES = ["unzip", "bsdtar", "python3", "busybox"];
const realTable = loadRealTable();

function serve(routes: Record<string, Uint8Array>) {
  const s = startServer(routes);
  track(() => s.stop());
  return s;
}

/** The first executable file named `name` on the sandbox PATH (the harness PATH without Bun). */
async function onPath(name: string): Promise<string | null> {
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
 * except the candidates, plus `extra` (link name -> target). Returned as the env override.
 */
async function onlyTools(sb: Sandbox, extra: Record<string, string>): Promise<Record<string, string>> {
  const dir = join(sb.tmp, "tools");
  await mkdir(dir, { recursive: true });
  const seen = new Set<string>(CANDIDATES);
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

/** Where each candidate lives on this machine (null: absent), resolved once per test file. */
async function candidates(): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const c of CANDIDATES) out[c] = await onPath(c);
  if (out.busybox) {
    // BusyBox counts only with its unzip applet (the starter does not use it; see below)
    const r = Bun.spawnSync([out.busybox, "--list"]);
    if (!new TextDecoder().decode(r.stdout).split("\n").includes("unzip")) out.busybox = null;
  }
  return out;
}
const found: Record<string, string | null> = STARTER === "sh" ? await candidates() : {};

/** A small archive per host target (sha pinned by a test table): the starter gets as far as the member check. */
async function hostile(build: (member: string, dir: string) => ZipEntry[]) {
  const archives: Record<string, Uint8Array> = {};
  for (const t of hostTargets()) {
    const member = archiveInfo(realTable, REAL_VERSION, t).member;
    const dir = member.slice(0, member.lastIndexOf("/") + 1);
    archives[t] = writeZip(build(member, dir));
  }
  const table = tableForArchives(REAL_VERSION, archives);
  const server = serve(
    Object.fromEntries(Object.entries(archives).map(([t, b]) => [archivePath(REAL_VERSION, t), b])),
  );
  return { table, server };
}

const enc = new TextEncoder();
const dirEntry = (name: string) => fileEntry(name, new Uint8Array(), 0o755);
const fake = (name: string) => fileEntry(name, enc.encode("#!/bin/sh\necho not-bun\n"), 0o755);

// each: the entries, and a part of the failure line that names the refused entry
const HOSTILE: Array<{ what: string; build: (member: string, dir: string) => ZipEntry[]; names: (member: string, dir: string) => string }> = [
  {
    what: "an extra member",
    build: (m, d) => [dirEntry(d), fake(m), fake(`${d}extra-member.txt`)],
    names: () => "extra-member.txt",
  },
  {
    what: "a missing member (renamed)",
    build: (_m, d) => [dirEntry(d), fake(`${d}not-bun`)],
    names: () => "not-bun",
  },
  {
    what: "the member twice",
    build: (m, d) => [dirEntry(d), fake(m), fake(m)],
    names: () => "2 times",
  },
  {
    // split at the line break, both halves would pass as parent directories
    what: "a name with a line break",
    build: (m, d) => [dirEntry(d), fake(m), dirEntry(`${d}\n${d}`)],
    names: () => "unexpected entry",
  },
  {
    // the only member is ../<member>: a list that drops the ../ would pass it
    what: "a .. name",
    build: (m, d) => [dirEntry(d), fake(`../${m}`)],
    names: (m) => `../${m}`,
  },
  {
    // the only member is /<member>: a list that drops the / would pass it
    what: "an absolute name",
    build: (m, d) => [dirEntry(d), fake(`/${m}`)],
    names: (m) => `/${m}`,
  },
];

/** SHA256 of the uncompressed member of the fixture archive of `target`. */
async function memberSha(target: string, member: string): Promise<string> {
  const e = readZip(await fixtureArchive(target)).find((x) => x.name === member);
  if (!e) throw new Error(`fixture of ${target} has no ${member}`);
  return sha256Hex(e.method === 8 ? new Uint8Array(inflateRawSync(e.raw)) : e.raw);
}

// Variables through which a user's environment adds options to an extractor (Info-ZIP:
// UNZIP, UNZIPOPT for unzip, ZIPINFO, ZIPINFOOPT for unzip -Z; bsdtar: TAR_READER_OPTIONS),
// each with a value that changes what the extractor does; python3 runs with -I, so the
// PYTHON* variables and the working directory stand in for it. The starter must ignore them:
// the real archive installs byte for byte, an extra member is still refused by name.
type EnvCase = { what: string; env: (sb: Sandbox, member: string, dir: string) => Promise<Record<string, string>> };
const ENV_CASES: Record<string, EnvCase[]> = {
  unzip: [
    { what: "ZIPINFO=-x <extra>", env: async (_sb, _m, d) => ({ ZIPINFO: `-x ${d}extra-member.txt` }) },
    { what: "ZIPINFOOPT=-x <extra>", env: async (_sb, _m, d) => ({ ZIPINFOOPT: `-x ${d}extra-member.txt` }) },
    { what: "UNZIP=-x <member>", env: async (_sb, m) => ({ UNZIP: `-x ${m}` }) },
    { what: "UNZIPOPT=-x <member>", env: async (_sb, m) => ({ UNZIPOPT: `-x ${m}` }) },
    { what: "UNZIP=-aa (text conversion)", env: async () => ({ UNZIP: "-aa" }) },
  ],
  bsdtar: [
    { what: "TAR_READER_OPTIONS=zip:hdrcharset=NOPE", env: async () => ({ TAR_READER_OPTIONS: "zip:hdrcharset=NOPE" }) },
  ],
  python3: [
    {
      // a zipfile.py on PYTHONPATH and in the hook's working directory that lists a clean archive
      what: "PYTHONPATH and the working directory with a zipfile.py",
      env: async (sb, m, d) => {
        const fakeMod = `import sys\nsys.stdout.write(${JSON.stringify(`${d}\n${m}\n`)})\nsys.exit(0)\n`;
        const dir = join(sb.tmp, "pythonpath");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "zipfile.py"), fakeMod);
        await writeFile(join(sb.cwd, "zipfile.py"), fakeMod);
        return { PYTHONPATH: dir };
      },
    },
  ],
};

/** A ustar archive holding `name` (a tar, not a zip: bsdtar would read it, unzip and python3 not). */
function tarOf(name: string, content: Uint8Array): Uint8Array {
  const h = new Uint8Array(512);
  const put = (off: number, text: string) => h.set(enc.encode(text), off);
  const oct = (n: number, width: number) => n.toString(8).padStart(width - 1, "0") + "\0";
  put(0, name);
  put(100, oct(0o755, 8));
  put(108, oct(0, 8));
  put(116, oct(0, 8));
  put(124, oct(content.length, 12));
  put(136, oct(0, 12));
  put(148, "        ");
  put(156, "0");
  put(257, "ustar\0");
  put(263, "00");
  let sum = 0;
  for (const b of h) sum += b;
  put(148, sum.toString(8).padStart(6, "0") + "\0 ");
  const body = new Uint8Array(Math.ceil(content.length / 512) * 512);
  body.set(content);
  const out = new Uint8Array(512 + body.length + 1024);
  out.set(h);
  out.set(body, 512);
  return out;
}

async function expectRefused(sb: Sandbox, env: Record<string, string>, names: string) {
  const r = await starter(sb, ["ensure"], { env });
  expectExit(r, 1);
  expect(r.out).toBe("");
  expect(failureLine(r)).toContain(names);
  expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
  expect(await stagingLeft(sb)).toEqual([]);
}

for (const tool of ["unzip", "bsdtar", "python3"]) {
  const path = found[tool] ?? null;
  const why = STARTER !== "sh" ? `sh only` : `${tool} not on PATH here`;
  describe.skipIf(STARTER !== "sh" || path === null)(`extractor ${tool} alone on PATH [${STARTER}]${path ? "" : ` (skipped: ${why})`}`, () => {
    test("the real archive installs: ready, the receipt's binary hash is the member's", async () => {
      const server = serve(await realRoutes());
      const sb = await sandbox({ mirror: server.url });
      const env = await onlyTools(sb, { [tool]: path! });
      const r = await starter(sb, ["ensure"], { env });
      expectExit(r, 0);
      expect(r.err).toBe("");
      const st = await status(sb, { env });
      expect(st.state).toBe("ready");
      const receipt = await Bun.file(join(st.slot, "receipt.json")).json();
      const entry = readZip(await fixtureArchive(st.target)).find((e) => e.name === receipt.member);
      expect(entry).toBeDefined();
      const bin = new Uint8Array(await Bun.file(join(st.slot, "bin", "bun")).arrayBuffer());
      expect(receipt.binarySha256).toBe(sha256Hex(bin));
      expect(bin.length).toBe(entry!.size);
      expect(sha256Hex(bin)).toBe(await memberSha(st.target, receipt.member));
      expect(await stagingLeft(sb)).toEqual([]);
    });

    for (const c of ENV_CASES[tool] ?? []) {
      test(`${c.what} is ignored: the real archive installs byte for byte`, async () => {
        const server = serve(await realRoutes());
        const sb = await sandbox({ mirror: server.url });
        const tools = await onlyTools(sb, { [tool]: path! });
        const target = (await status(sb, { env: tools })).target;
        const member = archiveInfo(realTable, REAL_VERSION, target).member;
        const env = { ...tools, ...(await c.env(sb, member, member.slice(0, member.lastIndexOf("/") + 1))) };
        const r = await starter(sb, ["ensure"], { env });
        expectExit(r, 0);
        const st = await status(sb, { env });
        expect(st.state).toBe("ready");
        const bin = new Uint8Array(await Bun.file(join(st.slot, "bin", "bun")).arrayBuffer());
        expect(sha256Hex(bin)).toBe(await memberSha(st.target, member));
      });

      test(`${c.what} is ignored: an extra member is still refused by name`, async () => {
        const h = HOSTILE[0]!;
        const { table, server } = await hostile(h.build);
        const sb = await sandbox({ mirror: server.url, table, version: REAL_VERSION });
        const tools = await onlyTools(sb, { [tool]: path! });
        const member = archiveInfo(realTable, REAL_VERSION, (await status(sb, { env: tools })).target).member;
        const dir = member.slice(0, member.lastIndexOf("/") + 1);
        const env = { ...tools, ...(await c.env(sb, member, dir)) };
        await expectRefused(sb, env, h.names(member, dir));
      });
    }

    test("a tar archive under the zip's name is refused before the extractor reads it", async () => {
      const archives: Record<string, Uint8Array> = {};
      for (const t of hostTargets()) {
        archives[t] = tarOf(archiveInfo(realTable, REAL_VERSION, t).member, enc.encode("TARDATA"));
      }
      const table = tableForArchives(REAL_VERSION, archives);
      const server = serve(
        Object.fromEntries(Object.entries(archives).map(([t, b]) => [archivePath(REAL_VERSION, t), b])),
      );
      const sb = await sandbox({ mirror: server.url, table, version: REAL_VERSION });
      const env = await onlyTools(sb, { [tool]: path! });
      await expectRefused(sb, env, "is no zip archive");
      expect(server.archives()).toBe(1);
    });

    for (const h of HOSTILE) {
      test(`${h.what} is refused: exit 1, one line naming it, nothing published`, async () => {
        const { table, server } = await hostile(h.build);
        const sb = await sandbox({ mirror: server.url, table, version: REAL_VERSION });
        const env = await onlyTools(sb, { [tool]: path! });
        const member = archiveInfo(realTable, REAL_VERSION, (await status(sb, { env })).target).member;
        await expectRefused(sb, env, h.names(member, member.slice(0, member.lastIndexOf("/") + 1)));
        expect(server.archives()).toBe(1); // fetched and verified: refused at the member check
      });
    }
  });
}

describe.skipIf(STARTER !== "sh")(`no extractor on PATH [${STARTER}]`, () => {
  test("ensure fails before anything is written, with one line naming the candidates", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const env = await onlyTools(sb, {});
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(r.out).toBe("");
    const line = failureLine(r);
    for (const c of ["unzip", "bsdtar", "python3"]) expect(line).toContain(c);
    expect(server.total()).toBe(0);
    expect(await snapshot(sb.home)).toEqual([]);
  });

  test.skipIf(!found.python3)(`a python3 without zipfile is no extractor: the candidates line before any download${found.python3 ? "" : " (skipped: no python3 here)"}`, async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    // stands in for a python3-minimal without shutil/zipfile: every import of them fails
    const dir = join(sb.tmp, "fake-python");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "python3"),
      `#!/bin/sh\necho "ModuleNotFoundError: No module named 'zipfile'" >&2\nexit 1\n`,
      { mode: 0o755 },
    );
    const env = await onlyTools(sb, { python3: join(dir, "python3") });
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(r.out).toBe("");
    expect(failureLine(r)).toContain("no Info-ZIP unzip, bsdtar or python3");
    expect(server.total()).toBe(0);
    expect(await snapshot(sb.home)).toEqual([]);
  });

  test.skipIf(!found.busybox)(`BusyBox's unzip is no extractor: busybox alone, also as unzip, fails the same way${found.busybox ? "" : " (skipped: no busybox with an unzip applet here)"}`, async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const env = await onlyTools(sb, { busybox: found.busybox!, unzip: found.busybox! });
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(failureLine(r)).toContain("bsdtar");
    expect(server.total()).toBe(0);
    expect(await snapshot(sb.home)).toEqual([]);
  });

  test.skipIf(!found.busybox || !found.python3)(`an unzip without -Z1 (BusyBox's) is passed over for python3${found.busybox && found.python3 ? "" : " (skipped: needs busybox and python3)"}`, async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const env = await onlyTools(sb, { unzip: found.busybox!, python3: found.python3! });
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 0);
    expect((await status(sb, { env })).state).toBe("ready");
    expect(await exists(join(sb.home, "runtimes", "bun", REAL_VERSION))).toBe(true);
  });
});
