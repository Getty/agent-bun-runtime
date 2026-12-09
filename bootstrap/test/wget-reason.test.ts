// k17: with wget only (no curl on PATH) getty-bun.sh runs `wget --no-config -q`, so a failed
// download ended in "failed (wget exit N): " with nothing after the colon. Wanted: the one
// failure line ends with the last line of wget's own stderr, as the curl branch does.
//
// Asserted: with curl taken off PATH and a real GNU wget (the starter takes none other), a 404
// and a refused connection each give exactly one `getty-bun: ` line that names the wget exit and
// carries a reason after the colon. The 404 reason names the status.
//
// sh on Linux and macOS only, and only where a GNU wget with --no-config is on PATH.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/wget-reason.test.ts

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { STARTER, cleanupAll, expectExit, failureLine, sandbox, startServer, starter, track } from "./lib/harness";
import { onPath, onlyTools } from "./lib/tools";

setDefaultTimeout(120_000);
afterEach(cleanupAll);

const wget = STARTER === "sh" ? await onPath("wget") : null;
const unzip = STARTER === "sh" ? await onPath("unzip") : null;
const gnuWget =
  wget !== null && Bun.spawnSync([wget, "--no-config", "--version"], { stdin: "ignore", stderr: "ignore" }).stdout.toString().startsWith("GNU Wget");
const skip = STARTER !== "sh" || process.platform === "win32" || !gnuWget || unzip === null;
const why = skip ? `needs the sh starter with GNU wget and unzip on PATH (starter ${STARTER}, wget ${wget}, unzip ${unzip})` : "";
if (skip) console.warn(`[bootstrap-test] SKIP wget failure reason: ${why}`);

async function wgetOnly(url: string) {
  const sb = await sandbox({ mirror: url });
  const env = await onlyTools(sb, { wget: wget!, unzip: unzip! }, ["curl"]);
  return { sb, env };
}

// what follows "failed (wget exit N): "
const reasonOf = (line: string) => /failed \(wget exit \d+\): (.*)$/.exec(line)?.[1];

describe.skipIf(skip)(`wget-only download failure carries wget's reason [${STARTER}]${skip ? ` (skipped: ${why})` : ""}`, () => {
  test("a 404 ends the one line with wget's own last stderr line", async () => {
    const server = startServer({});
    track(() => server.stop());
    const { sb, env } = await wgetOnly(server.url);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(server.archives(), "wget reached the fixture server").toBeGreaterThan(0);
    const line = failureLine(r);
    const reason = reasonOf(line);
    expect(reason, line).toBeDefined();
    expect(reason!.trim().length, `nothing after the colon: ${JSON.stringify(line)}`).toBeGreaterThan(0);
    expect(reason, line).toContain("404");
  });

  test("a refused connection ends the one line with a reason too", async () => {
    const server = startServer({});
    const url = server.url;
    server.stop();
    const { sb, env } = await wgetOnly(url);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    const reason = reasonOf(line);
    expect(reason, line).toBeDefined();
    expect(reason!.trim().length, `nothing after the colon: ${JSON.stringify(line)}`).toBeGreaterThan(0);
  });
});
