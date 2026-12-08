// k12: getty-bun.sh picks linux-x64 or linux-x64-baseline from the avx2 flag alone. A CPU that
// reports avx2 and still dies with SIGILL (a hypervisor or a masked CPU) makes the install
// probe of the linux-x64 Bun exit 132, and the install ends with "does not run". Wanted, as
// getty-bun.ps1 does for STATUS_ILLEGAL_INSTRUCTION (getty-bun.ps1 Install-Pinned): in the
// install path only, a probe exit of 132 on linux-x64 installs linux-x64-baseline under its own
// lock and runs that. The ps1 analogue is the contract of these rows:
//   - exit 0, the entry ran with the baseline Bun, stdout of `ensure` empty,
//   - NO stderr line (the ps1 prints none on the fallback),
//   - the linux-x64 slot is never published (no directory, no receipt); only the baseline slot
//     is, with its own receipt; staging is empty afterwards,
//   - a later call takes the fast path (baseline slot exists), no request.
// A probe exit other than 132 does not retry: exit 1, one "does not run" line, no baseline
// request, nothing published (same as before; these rows guard the change, they are green now).
//
// The fixture: two archives whose `bun` is a shell script. linux-x64's answers `--version` with
// the exit code under test; the baseline's prints the pinned version and, run as the entry's
// Bun, `fake-bun:<target>` plus its arguments. "avx2 present" comes from a fake `sed` in front
// of PATH that answers the starter's one read of /proc/cpuinfo with an avx2 flags line and
// passes every other call to the real sed (the starter reads the file only through sed).
//
// sh on an x64 Linux host only: getty-bun.ps1 needs a Windows executable that dies with
// 0xC000001D, which this suite cannot build on Linux (its fallback is source-checked, README).
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/sigill-fallback.test.ts

import { afterEach, describe, expect, setDefaultTimeout } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  HOST_PLATFORM,
  REAL_VERSION,
  STARTER,
  archivePath,
  cleanupAll,
  exists,
  expectExit,
  failureLine,
  lines,
  pathWithoutBun,
  publishedTargets,
  ranTarget,
  sandbox,
  slotDir,
  stagingLeft,
  starter,
  startServer,
  status,
  tableForArchives,
  track,
} from "./lib/harness";
import { fileEntry, writeZip } from "./lib/zip";
import { testWhen } from "./lib/when";

setDefaultTimeout(120_000);
afterEach(cleanupAll);

const X64 = "linux-x64";
const BASELINE = "linux-x64-baseline";
const ENABLED = STARTER === "sh" && HOST_PLATFORM === "linux" && process.arch === "x64";
const WHY = `needs getty-bun.sh on an x64 Linux host (starter ${STARTER}, ${process.platform}/${process.arch})`;

const enc = new TextEncoder();
const member = (t: string) => `bun-${t}/bun`;

/** A `bun` that answers --version with `versionExit` (0: the pinned version) and otherwise names itself. */
function fakeBun(target: string, versionExit: number): Uint8Array {
  // 132 is a real death by SIGILL (the parent shell sees 132 and may print "Illegal instruction"),
  // not an `exit 132`: the starter must keep that shell message off its stderr.
  const version =
    versionExit === 0
      ? `echo ${REAL_VERSION}; exit 0`
      : versionExit === 132
        ? "kill -ILL $$; exit 0"
        : `exit ${versionExit}`;
  return enc.encode(
    `#!/bin/sh\ncase " $* " in *" --version "*) ${version} ;; esac\nprintf 'fake-bun:%s\\n' '${target}'\nfor a in "$@"; do printf 'arg:%s\\n' "$a"; done\n`,
  );
}

async function fixture(x64Exit: number) {
  const archives: Record<string, Uint8Array> = {
    [X64]: writeZip([fileEntry(member(X64), fakeBun(X64, x64Exit), 0o755)]),
    [BASELINE]: writeZip([fileEntry(member(BASELINE), fakeBun(BASELINE, 0), 0o755)]),
  };
  const table = tableForArchives(REAL_VERSION, archives);
  const server = startServer(Object.fromEntries(Object.entries(archives).map(([t, b]) => [archivePath(REAL_VERSION, t), b])));
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url, table, version: REAL_VERSION });

  // PATH in front: a sed that reports avx2 for /proc/cpuinfo
  const dir = await mkdtemp(join(tmpdir(), "abr-k12-"));
  track(() => rm(dir, { recursive: true, force: true }));
  const realSed = Bun.which("sed", { PATH: pathWithoutBun() });
  if (!realSed) throw new Error("no sed on PATH to pass through to");
  const fake = join(dir, "sed");
  await writeFile(
    fake,
    `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = /proc/cpuinfo ]; then echo 'flags		: fpu sse2 avx avx2'; exit 0; fi\ndone\nexec '${realSed}' "$@"\n`,
  );
  await chmod(fake, 0o755);
  const env = { PATH: `${dir}${delimiter}${sb.env.PATH}` };
  return { sb, server, env };
}

describe(`k12: a linux-x64 probe that exits 132 [${STARTER}]`, () => {
  testWhen(ENABLED, WHY, "ensure installs linux-x64-baseline instead, silently; run uses it; the next call is the fast path", async () => {
    const { sb, server, env } = await fixture(132);

    const ensured = await starter(sb, ["ensure"], { env });
    expectExit(ensured, 0);
    expect(ensured.out).toBe("");
    expect(lines(ensured.err), "the ps1 fallback prints no line").toEqual([]);

    // x64 was tried first (avx2 reported), then the baseline
    expect(server.count(archivePath(REAL_VERSION, X64))).toBe(1);
    expect(server.count(archivePath(REAL_VERSION, BASELINE))).toBe(1);
    expect(await publishedTargets(sb, REAL_VERSION)).toEqual([BASELINE]);
    expect(await exists(slotDir(sb, REAL_VERSION, X64))).toBe(false); // no slot, no receipt of the x64 build
    const receipt = JSON.parse(await Bun.file(join(slotDir(sb, REAL_VERSION, BASELINE), "receipt.json")).text());
    expect(receipt.target).toBe(BASELINE);
    expect(receipt.version).toBe(REAL_VERSION);
    expect(await stagingLeft(sb)).toEqual([]);

    const st = await status(sb, { env });
    expect(st.target).toBe(BASELINE);
    expect(st.state).toBe("ready");

    const before = server.total();
    const r = await starter(sb, ["run", "entries/info.ts", "one", "two"], { env });
    expectExit(r, 0);
    expect(ranTarget(r.out, BASELINE), `stdout ${JSON.stringify(r.out)}, stderr ${JSON.stringify(r.err)}`).toBe(true);
    expect(ranTarget(r.out, X64)).toBe(false);
    expect(r.err).toBe("");
    expect(server.total(), "the fast path made a request").toBe(before);
  });

  testWhen(ENABLED, WHY, "a first call that is a run installs the baseline and runs the entry with it, exit 0", async () => {
    const { sb, env } = await fixture(132);
    const r = await starter(sb, ["run", "entries/info.ts", "a b", ""], { env });
    expectExit(r, 0);
    expect(ranTarget(r.out, BASELINE), `stdout ${JSON.stringify(r.out)}, stderr ${JSON.stringify(r.err)}`).toBe(true);
    expect(await publishedTargets(sb, REAL_VERSION)).toEqual([BASELINE]);
  });
});

describe(`k12: a linux-x64 probe that fails otherwise does not retry [${STARTER}]`, () => {
  for (const code of [1, 139]) {
    testWhen(ENABLED, WHY, `exit ${code}: exit 1, one "does not run" line, no baseline request, nothing published`, async () => {
      const { sb, server, env } = await fixture(code);
      const r = await starter(sb, ["ensure"], { env });
      expectExit(r, 1);
      expect(r.out).toBe("");
      expect(failureLine(r)).toContain("does not run");
      expect(server.count(archivePath(REAL_VERSION, X64))).toBe(1);
      expect(server.count(archivePath(REAL_VERSION, BASELINE))).toBe(0);
      expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
      expect(await stagingLeft(sb)).toEqual([]);
    });
  }
});
