// k98: getty-bun.sh run by a shell whose PATH has no `uname` (Git for Windows' usr\bin\bash.exe
// started without a login shell has no /usr/bin on PATH) used to end with "getty-bun: uname failed"
// and no cause. Wanted: when `uname -sm` fails and `command -v uname` finds nothing, the one line
// names the cause and the way out; when uname exists but fails, the old "uname failed" stays.
//
// Asserted, for `status` and `ensure`, under /usr/bin/dash (and `busybox sh` when
// GETTY_BUN_TEST_BUSYBOX names a BusyBox), each started by absolute path with a PATH that names an
// empty directory: exit 1, nothing on stdout, exactly the new line, and no GETTY_HOME created
// (the failure comes before anything else). A fake `uname` that exits 3 gives `getty-bun: uname failed`.
//
// k102: `run-mcp` with a PATH that lacks uname AND awk (the same empty directory) must end after
// that one line with exit 1 and nothing on stdout: mcp_stub has no awk to become, and used to
// end with 127 ("awk: not found"). The guard is `command -v awk` in mcp_stub.
//
// Linux and macOS only (on Windows the sh starter forwards to PowerShell). Nothing is registered
// on a PowerShell starter's run or on Windows.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/uname-path.test.ts

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { IS_WIN, STARTER, cleanupAll, expectExit, failureLine, run, sandbox, type Sandbox } from "./lib/harness";

setDefaultTimeout(60_000);
afterEach(cleanupAll);

const NOT_FOUND =
  "getty-bun: uname not found on PATH; under Git Bash start bin\\bash.exe or bash -l (usr\\bin\\bash.exe without a login shell has no /usr/bin on PATH)";

const busybox = process.env.GETTY_BUN_TEST_BUSYBOX;
const shells: Array<{ name: string; argv: string[] | null; missing: string }> = [
  {
    name: "dash",
    argv: existsSync("/usr/bin/dash") ? ["/usr/bin/dash"] : null,
    missing: "/usr/bin/dash is not installed on this machine (CI installs it)",
  },
  {
    name: "busybox sh",
    argv: busybox && existsSync(busybox) ? [busybox, "sh"] : null,
    missing: busybox ? `GETTY_BUN_TEST_BUSYBOX=${busybox} does not exist` : "GETTY_BUN_TEST_BUSYBOX is not set",
  },
];

/** The starter under `shell` by absolute path, with PATH = `pathDir` only. */
async function call(sb: Sandbox, shell: string[], pathDir: string, command: string) {
  return run([...shell, join(sb.root, "bootstrap", "getty-bun.sh"), command], {
    env: { ...sb.env, PATH: pathDir },
    cwd: sb.cwd,
    timeoutMs: 30_000,
  });
}

async function emptyPath(sb: Sandbox): Promise<string> {
  const dir = join(sb.tmp, "empty-path");
  await mkdir(dir, { recursive: true });
  return dir;
}

if (STARTER === "sh" && !IS_WIN) {
  for (const sh of shells) {
    const skip = sh.argv === null;
    if (skip) console.warn(`[bootstrap-test] SKIP uname missing from PATH [${sh.name}]: ${sh.missing}`);
    describe.skipIf(skip)(`a PATH without uname gets a line that names the cause [${sh.name}]${skip ? ` (SKIPPED: ${sh.missing})` : ""}`, () => {
      for (const command of ["status", "ensure"]) {
        test(`${command}: no uname on PATH -> the new line, exit 1`, async () => {
          const sb = await sandbox();
          const r = await call(sb, sh.argv!, await emptyPath(sb), command);
          expectExit(r, 1);
          expect(r.out).toBe("");
          expect(failureLine(r)).toBe(NOT_FOUND);
          expect(existsSync(sb.home), "nothing was created under GETTY_HOME").toBe(false);
        });
      }

      test("run-mcp: no uname and no awk on PATH -> the new line only, exit 1 (not 127), no stub", async () => {
        const sb = await sandbox();
        const r = await call(sb, sh.argv!, await emptyPath(sb), "run-mcp");
        expectExit(r, 1);
        expect(r.out).toBe("");
        expect(failureLine(r)).toBe(NOT_FOUND);
        expect(r.err.trim().split("\n"), "the k98 line is the only stderr line").toEqual([NOT_FOUND]);
        expect(existsSync(sb.home), "nothing was created under GETTY_HOME").toBe(false);
      });

      for (const command of ["status", "ensure"]) {
        test(`${command}: a uname that exists and fails keeps "uname failed"`, async () => {
          const sb = await sandbox();
          const dir = join(sb.tmp, "failing-uname");
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, "uname"), "#!/bin/sh\nexit 3\n");
          await chmod(join(dir, "uname"), 0o755);
          const r = await call(sb, sh.argv!, dir, command);
          expectExit(r, 1);
          expect(r.out).toBe("");
          expect(failureLine(r)).toBe("getty-bun: uname failed");
        });
      }
    });
  }
}
