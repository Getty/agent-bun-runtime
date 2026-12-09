// k13: getty-bun.ps1 runs bun.exe as a child (System.Diagnostics.Process). A host that ends the
// PowerShell process by PID only (Stop-Process -Id, TerminateProcess; a timeout that does not
// kill the tree) must not leave bun.exe running. Intended behavior: bun.exe belongs to a job
// object that ends with the starter (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE), so it dies with it.
//
// The test starts the starter with `run` on an entry that writes its own pid to a file and then
// sleeps 60 s; once the file exists it ends exactly the PowerShell process it started
// (process.kill(pid): TerminateProcess, no tree kill; the harness's killTree is not used for
// that) and asserts that the recorded bun.exe pid is gone within 10 s.
//
// Cleanup (afterEach): the recorded bun.exe pid, if it is still alive, is ended (a process this
// test caused; the alive check and the kill follow each other at once, so a reused pid is not a
// practical risk), then cleanupAll removes the sandbox.
//
// Two more rows (k13, README "Bun ends with the starter"): a `run` that installs builds the DLL and
// binds Bun in the same process (fresh GETTY_HOME, kill PowerShell, bun.exe gone); a `run` on a
// ready slot without the DLL builds nothing (no `cache` dir) and binds nothing (bun.exe survives
// the kill of PowerShell; the test then ends the recorded pid).
//
// Windows PowerShell starters only. Known gap, no row: the Git Bash forwarding. On its empty-pipe
// path a kill of bash's PID never reaches PowerShell, so bun.exe outlives it (card k13 round six);
// the suite has no row that ends bash.exe and then looks for bun.exe.
//
//   GETTY_BUN_TEST_STARTER=powershell bun test bootstrap/test/job-object.test.ts   (or pwsh)

import { afterEach, expect, setDefaultTimeout } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { IS_WIN, STARTER, cleanupAll, exists, expectExit, install, pollUntil, realRoutes, sandbox, startLive, starter, startServer, starterCmd, track } from "./lib/harness";
import { testWhen } from "./lib/when";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const ON = IS_WIN && STARTER !== "sh";
const WHY = `needs a PowerShell starter on Windows (starter ${STARTER}, ${process.platform})`;

const ENTRY_PIDSLEEP = `// writes its own pid to the file named by argv[2], then sleeps 60 s
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], String(process.pid));
await Bun.sleep(60_000);
`;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

type Sb = Awaited<ReturnType<typeof sandbox>>;

// starts `run entries/pidsleep.ts <pidfile>`, waits for the pid file; returns the pids
async function startPidSleep(sb: Sb) {
  await writeFile(join(sb.root, "entries", "pidsleep.ts"), ENTRY_PIDSLEEP);
  const pidFile = join(sb.tmp, "entry.pid");
  const state = { bunPid: 0 };
  track(() => {
    if (state.bunPid !== 0 && alive(state.bunPid)) {
      console.warn(`[job-object] bun.exe ${state.bunPid} outlived its starter; ending it (the process this test caused)`);
      try {
        process.kill(state.bunPid);
      } catch {}
    }
  });
  const live = startLive(starterCmd(sb.root, ["run", "entries/pidsleep.ts", pidFile]), { env: sb.env, cwd: sb.cwd });
  await pollUntil(async () => {
    try {
      return /^\d+$/.test(await readFile(pidFile, "utf8"));
    } catch {
      return false;
    }
  }, 60_000, `the entry's pid file ${pidFile} (starter stderr ${JSON.stringify(live.stderr())})`);
  state.bunPid = Number(await readFile(pidFile, "utf8"));
  expect(state.bunPid).not.toBe(live.pid);
  expect(alive(state.bunPid), "the entry's bun.exe is not running before the kill").toBe(true);
  return { live, state };
}

async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await Bun.sleep(250);
  }
  return !alive(pid);
}

testWhen(ON, WHY, `${STARTER}: bun.exe ends when the host ends the PowerShell process by its pid alone`, async () => {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  await install(sb);
  const { live, state } = await startPidSleep(sb);

  process.kill(live.pid); // TerminateProcess of exactly the PowerShell this test started
  await live.exit(30_000);

  expect(await goneWithin(state.bunPid, 10_000), `bun.exe (pid ${state.bunPid}) still runs 10 s after its PowerShell parent (pid ${live.pid}) was ended`).toBe(true);
});

testWhen(ON, WHY, `${STARTER}: a run that installs builds the job DLL and binds bun.exe in the same process`, async () => {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  expect(await exists(sb.home), "GETTY_HOME starts fresh").toBe(false);
  const { live, state } = await startPidSleep(sb); // this run installs, builds, loads, binds

  process.kill(live.pid);
  await live.exit(30_000);

  expect(await goneWithin(state.bunPid, 10_000), `bun.exe (pid ${state.bunPid}) still runs 10 s after the installing run's PowerShell (pid ${live.pid}) was ended`).toBe(true);
});

testWhen(ON, WHY, `${STARTER}: a run on a ready slot without the job DLL builds none and does not bind bun.exe`, async () => {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  const quick = await starter(sb, ["run", "entries/echo.ts"]); // installs, builds the DLL, exits
  expectExit(quick, 0);
  const cache = join(sb.home, "cache");
  await rm(cache, { recursive: true, force: true });
  const { live, state } = await startPidSleep(sb); // ready slot, no DLL: run only loads
  expect(await exists(cache), "run on a ready slot builds no DLL (no cache dir)").toBe(false);

  process.kill(live.pid);
  await live.exit(30_000);

  await Bun.sleep(3_000);
  expect(alive(state.bunPid), `bun.exe (pid ${state.bunPid}) died with PowerShell although no job DLL was loaded`).toBe(true);
  expect(await exists(cache), "no cache dir after the kill either").toBe(false);
  // afterEach ends the recorded bun.exe pid
});
