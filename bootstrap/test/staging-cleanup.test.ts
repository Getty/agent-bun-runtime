// k64: staging is grouped per target and an install clears the stale entries of its own target.
//
// Layout the tests assume (the workers may follow it or push back):
//
//   <GETTY_HOME>/runtimes/bun/.staging/<version>/<target>/<id>/      one directory per install
//
// - an install, under that target's install lock, deletes the OTHER entries of the same
//   <version>/<target> (leftovers of a SIGKILLed install or a host's group kill); whether before
//   or after its own install is not asserted, only that they are gone once it has succeeded;
// - it never touches another target's or another version's entries;
// - it never touches anything while another process holds the target's lock (the holder's own
//   entry is one of those): the cleanup runs after the lock is taken, not before;
// - the fast path (slot ready) does no cleanup: a leftover stays until the next install. That is
//   how the test shows "no cleanup work on the hook path" without counting directory reads, which
//   a black-box test cannot do cheaply (not asserted: "no new directory reads").
//
// Leftovers are planted by the test as plain directories (a real SIGKILL leaves exactly that);
// no process is killed here. The starter is the one under GETTY_BUN_TEST_STARTER, installing from
// a local fixture server into a temporary GETTY_HOME.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/staging-cleanup.test.ts

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  REAL_VERSION,
  cleanupAll,
  exists,
  expectExit,
  realRoutes,
  holdLock,
  lockFile,
  sandbox,
  stagingDir,
  starter,
  starterCmd,
  startLive,
  startServer,
  status,
  track,
  type Sandbox,
} from "./lib/harness";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

async function installable(): Promise<{ sb: Sandbox; target: string; requests: () => number }> {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  const target = (await status(sb)).target;
  return { sb, target, requests: () => server.total() };
}

/** A leftover install of `version`/`target`: a directory with a unzipped-looking tree. */
async function plant(sb: Sandbox, version: string, target: string, id: string): Promise<string> {
  const dir = join(stagingDir(sb), version, target, id);
  await mkdir(join(dir, "slot", "bin"), { recursive: true });
  await writeFile(join(dir, "slot", "bin", "bun"), "left behind by a killed install\n");
  await writeFile(join(dir, "archive.zip"), "partial\n");
  return dir;
}

const otherTargetOf = (t: string) => (t.endsWith("-baseline") ? t.slice(0, -"-baseline".length) : `${t}-baseline`);

describe("staging cleanup per target (k64)", () => {
  test("after a successful install the stale entries of the same version and target are gone", async () => {
    const { sb, target } = await installable();
    const a = await plant(sb, REAL_VERSION, target, "dead0001");
    const b = await plant(sb, REAL_VERSION, target, "dead0002");
    const r = await starter(sb, ["ensure"]);
    expectExit(r, 0);
    expect((await status(sb)).state).toBe("ready");
    expect(await exists(a), `${a} is still there`).toBe(false);
    expect(await exists(b), `${b} is still there`).toBe(false);
  });

  test("entries of another target stay", async () => {
    const { sb, target } = await installable();
    const stale = await plant(sb, REAL_VERSION, target, "dead0001");
    const other = await plant(sb, REAL_VERSION, otherTargetOf(target), "beef0001");
    expectExit(await starter(sb, ["ensure"]), 0);
    expect(await exists(stale), "the same target's leftover is still there").toBe(false);
    expect(await exists(other), `${other} (another target) was removed`).toBe(true);
  });

  test("entries of another version stay", async () => {
    const { sb, target } = await installable();
    const stale = await plant(sb, REAL_VERSION, target, "dead0001");
    const other = await plant(sb, "0.0.1", target, "beef0001");
    expectExit(await starter(sb, ["ensure"]), 0);
    expect(await exists(stale), "the same target's leftover is still there").toBe(false);
    expect(await exists(other), `${other} (another version) was removed`).toBe(true);
  });

  test("while another process holds the target's lock nothing is deleted; after its release the waiter cleans up", async () => {
    const { sb, target } = await installable();
    const stale = await plant(sb, REAL_VERSION, target, "dead0001"); // stands for the holder's own entry
    const holder = await holdLock(lockFile(sb, REAL_VERSION, target), 120);
    const live = startLive(starterCmd(sb.root, ["ensure"]), { env: sb.env, cwd: sb.cwd });
    await Bun.sleep(3000); // the waiter has had time to do anything it does before the lock
    expect(live.proc.exitCode, `the starter ended while the lock was held: ${live.stderr()}`).toBeNull();
    expect(await exists(stale), "an entry was deleted before the lock was taken").toBe(true);
    await holder.release();
    expect(await live.exit(120_000), live.stderr()).toBe(0);
    expect(await exists(stale), "the waiter did not clean up after taking the lock").toBe(false);
  });

  test("the fast path (slot ready) does no cleanup", async () => {
    const { sb, target } = await installable();
    expectExit(await starter(sb, ["ensure"]), 0);
    const stale = await plant(sb, REAL_VERSION, target, "dead0001");
    const r = await starter(sb, ["run", "entries/info.ts"]);
    expectExit(r, 0);
    expect(await exists(stale), "the hook path deleted a staging entry").toBe(true);
  });
});
