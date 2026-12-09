// k71: on Darwin x86_64 the starter must not fork `/usr/sbin/sysctl -n sysctl.proc_translated`
// (the Rosetta check) while a slot is ready. Wanted: slot-first like Linux. If the darwin-x64 slot
// is ready it runs, else if the darwin-aarch64 slot is ready it runs (x64 first: a shared GETTY_HOME
// must not send an Intel Mac to an arm64 Bun), and only with neither does the starter ask sysctl
// (install and status path).
//
// Seam (no starter change): Darwin is faked by a `uname` first on PATH, as in run-ready.test.ts.
// The starter calls sysctl by absolute path, which PATH cannot intercept, so the starter runs in
// a private user+mount namespace (`unshare -rm`) where a counting script is bind-mounted over
// /usr/sbin/sysctl. The script appends a line to a log and prints 0 (not translated). Linux
// only, and only where unprivileged user namespaces work and /usr/sbin/sysctl exists; elsewhere
// the tests skip with the reason (macOS: /usr/sbin is read-only under SIP, so the macos-15-intel
// leg does not run them).
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/darwin-sysctl.test.ts

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  STARTER,
  cleanupAll,
  expectExit,
  plantSlot,
  ranTarget,
  realRoutes,
  run,
  sandbox,
  startServer,
  starterCmd,
  track,
  type Sandbox,
} from "./lib/harness";
import { testWhen } from "./lib/when";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const SYSCTL = "/usr/sbin/sysctl";

function canIntercept(): string | null {
  if (STARTER !== "sh") return `starter ${STARTER}, not sh`;
  if (process.platform !== "linux") return `${process.platform}: /usr/sbin is not writable by a mount namespace`;
  if (!existsSync(SYSCTL)) return `no ${SYSCTL} on this host to bind over`;
  // the seam's own operation: a bind mount of a file over a file inside a private namespace
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "abr-k71-probe-"));
  try {
    writeFileSync(join(dir, "src"), "");
    writeFileSync(join(dir, "dst"), "");
    const r = Bun.spawnSync({ cmd: ["unshare", "-rm", "sh", "-c", 'mount --bind "$1" "$2"', "sh", join(dir, "src"), join(dir, "dst")], stdout: "ignore", stderr: "ignore" });
    return r.exitCode === 0 ? null : "unprivileged user and mount namespaces with a bind mount are not available (unshare -rm, mount --bind)";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const SKIP = canIntercept();

interface Seam {
  sb: Sandbox;
  calls(): Promise<number>;
  starter(args: string[]): ReturnType<typeof run>;
}

async function seam(translated = 0): Promise<Seam> {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  const dir = await mkdtemp(join(await realpath(tmpdir()), "abr-k71-"));
  track(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const fake = join(dir, "bin");
  await mkdir(fake);
  await writeFile(join(fake, "uname"), "#!/bin/sh\necho 'Darwin x86_64'\n", { mode: 0o755 });
  const log = join(dir, "sysctl.log");
  const counter = join(dir, "sysctl-counter");
  await writeFile(log, "");
  await writeFile(counter, `#!/bin/sh\necho "$*" >> '${log}'\necho ${translated}\n`, { mode: 0o755 });
  return {
    sb,
    calls: async () => (await readFile(log, "utf8")).split("\n").filter((l) => l !== "").length,
    starter: (args) =>
      run(
        ["unshare", "-rm", "sh", "-c", `mount --bind '${counter}' ${SYSCTL} && exec "$@"`, "sh", ...starterCmd(sb.root, args)],
        { env: { ...sb.env, PATH: `${fake}:${sb.env.PATH}` }, cwd: sb.cwd, timeoutMs: 120_000 },
      ),
  };
}

describe(`k71: no sysctl fork on the darwin-x64 fast path [${STARTER}]`, () => {
  for (const target of ["darwin-x64", "darwin-aarch64"]) {
    testWhen(SKIP === null, SKIP ?? "", `a ready ${target} slot runs on Darwin x86_64 without a sysctl call`, async () => {
      const s = await seam();
      await plantSlot(s.sb, target);
      const r = await s.starter(["run", "entries/info.ts"]);
      expect(await s.calls(), `run consulted sysctl (stderr ${JSON.stringify(r.err)})`).toBe(0);
      expectExit(r, 0);
      expect(ranTarget(r.out, target), `the ${target} slot did not run: stdout ${JSON.stringify(r.out)}`).toBe(true);
    });
  }

  testWhen(SKIP === null, SKIP ?? "", "with both slots ready darwin-x64 wins and sysctl is not called", async () => {
    const s = await seam();
    await plantSlot(s.sb, "darwin-aarch64");
    await plantSlot(s.sb, "darwin-x64");
    const r = await s.starter(["run", "entries/info.ts"]);
    expect(await s.calls(), `run consulted sysctl (stderr ${JSON.stringify(r.err)})`).toBe(0);
    expectExit(r, 0);
    expect(ranTarget(r.out, "darwin-x64"), `darwin-x64 did not win: stdout ${JSON.stringify(r.out)}`).toBe(true);
  });

  testWhen(SKIP === null, SKIP ?? "", "with no slot and sysctl printing 1 (Rosetta) the target is darwin-aarch64", async () => {
    const s = await seam(1);
    const r = await s.starter(["status"]);
    expectExit(r, 0);
    expect(JSON.parse(r.out).target).toBe("darwin-aarch64");
    expect(await s.calls()).toBe(1);
  });

  testWhen(SKIP === null, SKIP ?? "", "with no slot the starter consults sysctl (status), which also proves the seam counts", async () => {
    const s = await seam();
    const r = await s.starter(["status"]);
    expectExit(r, 0);
    expect(JSON.parse(r.out).target).toBe("darwin-x64");
    expect(await s.calls()).toBe(1);
  });
});
