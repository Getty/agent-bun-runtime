// k70: getty-bun.ps1 reads [Environment]::GetCommandLineArgs() and takes the arguments after the
// first -File whose leaf equals its own leaf. A script that is itself called getty-bun.ps1 and
// started with -File (an outer starter, a wrapper copy) and that calls the starter in process
// (`& ...\getty-bun.ps1 run entry a b`) made the starter read the OUTER process's arguments:
// executed on the Windows test machine with the HEAD starter, the entry got ["OUTER"], and with the outer
// `status` the inner `run` became `status`. An outer script of another name was fine.
//
// Asserted: the inner in-process call's entry gets exactly the inner call's own arguments
// (a plain one, an empty one, one with a space), whatever the outer's own arguments are; the
// control (outer script of another name) says the scenario itself works.
//
// PowerShell starters on Windows only: getty-bun.sh has no in-process call.
//
//   GETTY_BUN_TEST_STARTER=powershell bun test bootstrap/test/outer-script-args.test.ts   (or pwsh)

import { afterEach, describe, expect, setDefaultTimeout } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { IS_WIN, STARTER, cleanupAll, expectExit, install, realRoutes, run, sandbox, startServer, track, type Sandbox } from "./lib/harness";
import { testWhen } from "./lib/when";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const ON = IS_WIN && STARTER !== "sh";
const WHY = `needs a PowerShell starter on Windows (starter ${STARTER}, ${process.platform})`;

const INNER = ["inner1", "", "a b"];

/** An outer script `<tmp>/<dir>/<name>` that calls the sandbox's starter in process with INNER. */
async function outerScript(sb: Sandbox, dir: string, name: string): Promise<string> {
  const d = join(sb.tmp, dir);
  await mkdir(d, { recursive: true });
  const file = join(d, name);
  const starter = join(sb.root, "bootstrap", "getty-bun.ps1");
  await writeFile(file, `& '${starter}' run entries/info.ts inner1 '' 'a b'\nexit $LASTEXITCODE\n`);
  return file;
}

/** Start the outer script with -File, as a hook would start the starter. */
function startOuter(sb: Sandbox, file: string, args: string[]) {
  return run([STARTER, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, ...args], {
    env: sb.env,
    cwd: sb.cwd,
    timeoutMs: 120_000,
  });
}

async function setup() {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  await install(sb);
  return sb;
}

describe(`k70: an outer script of the starter's own name [${STARTER}]`, () => {
  testWhen(ON, WHY, "control: an outer script of another name hands the entry its own arguments", async () => {
    const sb = await setup();
    const r = await startOuter(sb, await outerScript(sb, "outer", "wrapper.ps1"), ["run", "entries/info.ts", "OUTER"]);
    expectExit(r, 0);
    expect(JSON.parse(r.out).argv, r.err).toEqual(INNER);
  });

  testWhen(ON, WHY, "outer getty-bun.ps1 with `run entries/info.ts OUTER`: the entry gets the inner arguments, not OUTER", async () => {
    const sb = await setup();
    const r = await startOuter(sb, await outerScript(sb, "outer", "getty-bun.ps1"), ["run", "entries/info.ts", "OUTER"]);
    expectExit(r, 0);
    expect(JSON.parse(r.out).argv, r.err).toEqual(INNER);
  });

  testWhen(ON, WHY, "outer getty-bun.ps1 with `status`: the inner call still runs the entry, not status", async () => {
    const sb = await setup();
    const r = await startOuter(sb, await outerScript(sb, "outer", "getty-bun.ps1"), ["status"]);
    expectExit(r, 0);
    expect(JSON.parse(r.out).argv, `${r.out} ${r.err}`).toEqual(INNER);
  });
});
