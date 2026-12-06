// The install's time limit (re-review of starter-distro-unzip, section 4): an install has
// until its start plus the lock wait plus 270 s; the Bun download gets what is left of that
// (curl --max-time, wget under timeout --foreground) and does not start with less than 30 s
// left. Either way the one getty-bun line names the limit, the partial archive stays and
// the next start resumes it.
//
// A fake `date` first on PATH moves the clock: its first `date +%s` (the install's start)
// prints the real time, every later one the real time plus FAKE_DATE_OFFSET seconds; any
// other call goes to the real date. With GETTY_BUN_LOCK_WAIT=5 the limit is 275 s after the
// start, so an offset of 275 - n leaves n seconds for the download.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/deadline.test.ts

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  IS_WIN,
  REAL_VERSION,
  STARTER,
  archivePath,
  cleanupAll,
  expectExit,
  failureLine,
  fileSize,
  fixtureArchive,
  realRoutes,
  sandbox,
  stagingLeft,
  starter,
  startServer,
  status,
  track,
  useMirror,
  type FixtureServer,
  type Sandbox,
  type ServerOptions,
} from "./lib/harness";
import { archiveInfo, loadRealTable } from "./lib/table";
import { onPath } from "./lib/tools";
import { testWhen } from "./lib/when";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const MIB = 1024 * 1024;
const LOCK_WAIT = 5;
const LIMIT = LOCK_WAIT + 270;
const NOT_POSIX = "Windows: getty-bun.ps1 has no install time limit";

async function serverWith(opts: ServerOptions): Promise<FixtureServer> {
  const s = startServer(await realRoutes(), opts);
  track(() => s.stop());
  return s;
}

async function facts(sb: Sandbox) {
  const st = await status(sb);
  const archive = archiveInfo(loadRealTable(), REAL_VERSION, st.target).archive;
  const dir = join(sb.home, "runtimes", "bun", ".downloads", REAL_VERSION, st.target);
  return {
    target: st.target,
    url: archivePath(REAL_VERSION, st.target),
    dir,
    part: join(dir, `${archive}.part`),
    total: (await fixtureArchive(st.target)).length,
  };
}

/** PATH and environment for a clock that jumps `offset` seconds after the install's start. */
async function jumpingClock(sb: Sandbox, offset: number): Promise<Record<string, string>> {
  const real = await onPath("date");
  if (!real) throw new Error("no date on PATH");
  const dir = join(sb.tmp, "fake-date");
  await mkdir(dir, { recursive: true });
  const count = join(dir, "count");
  await writeFile(
    join(dir, "date"),
    `#!/bin/sh
if [ "$#" -eq 1 ] && [ "$1" = +%s ]; then
  n=$(cat '${count}' 2>/dev/null) || n=0
  n=$((n + 1))
  echo "$n" >'${count}'
  t=$('${real}' +%s)
  if [ "$n" -gt 1 ]; then t=$((t + FAKE_DATE_OFFSET)); fi
  echo "$t"
  exit 0
fi
exec '${real}' "$@"
`,
    { mode: 0o755 },
  );
  return { PATH: `${dir}:${sb.env.PATH}`, FAKE_DATE_OFFSET: String(offset), GETTY_BUN_LOCK_WAIT: String(LOCK_WAIT) };
}

describe(`the install's time limit: lock wait + 270 s [${STARTER}]`, () => {
  testWhen(!IS_WIN, NOT_POSIX, "less than 30 s left at the download: one line naming the limit, no request, a partial archive stays", async () => {
    const sb = await sandbox();
    const f = await facts(sb);
    const bytes = await fixtureArchive(f.target);
    await mkdir(f.dir, { recursive: true });
    await writeFile(f.part, bytes.subarray(0, 2 * MIB));
    const server = await serverWith({ ranges: true });
    useMirror(sb, server.url);
    const env = await jumpingClock(sb, LIMIT - 10);

    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(r.out).toBe("");
    expect(failureLine(r)).toMatch(
      /^getty-bun: download of \S+ not started: only -?\d+ s left of the install's time limit \(lock wait \+ 270 s\); the next start tries again$/,
    );
    expect(server.requests.filter((q) => q.path === f.url)).toEqual([]);
    expect(await fileSize(f.part)).toBe(2 * MIB);
    expect(await stagingLeft(sb)).toEqual([]);
  });

  testWhen(!IS_WIN, NOT_POSIX, "the download reaches the limit: one line naming it, the .part stays, the next start resumes it", async () => {
    const sb = await sandbox();
    const f = await facts(sb);
    const stall = await serverWith({ ranges: true, cut: { afterBytes: 8 * MIB, mode: "stall" }, idleTimeout: 120 });
    useMirror(sb, stall.url);
    const env = await jumpingClock(sb, LIMIT - 32);

    const t0 = Date.now();
    const r = await starter(sb, ["ensure"], { env });
    const secs = (Date.now() - t0) / 1000;
    expectExit(r, 1);
    expect(r.out).toBe("");
    expect(failureLine(r)).toMatch(
      /^getty-bun: download of \S+ stopped after 3[0-3] s at the install's time limit \(lock wait \+ 270 s\); the partial file stays and the next start resumes it$/,
    );
    expect(secs).toBeGreaterThan(28);
    expect(secs).toBeLessThan(60);
    const size = await fileSize(f.part);
    expect(size).not.toBeNull();
    expect(size!).toBeGreaterThan(0);
    expect(size!).toBeLessThan(f.total);
    expect(await stagingLeft(sb)).toEqual([]);

    const next = await serverWith({ ranges: true });
    useMirror(sb, next.url);
    const again = await starter(sb, ["ensure"]);
    expectExit(again, 0);
    expect(next.requests.find((q) => q.path === f.url)?.range).toBe(`bytes=${size}-`);
    expect((await status(sb)).state).toBe("ready");
  });

  testWhen(!IS_WIN, NOT_POSIX, "with time left the install is unchanged: the clock is read, nothing ends early", async () => {
    const sb = await sandbox();
    const server = await serverWith({ ranges: true });
    useMirror(sb, server.url);
    const env = await jumpingClock(sb, 0);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 0);
    expect((await status(sb)).state).toBe("ready");
    // the start, the download's bound and nothing else read the clock as +%s
    expect(Number(await Bun.file(join(sb.tmp, "fake-date", "count")).text())).toBeGreaterThanOrEqual(2);
  });
});
