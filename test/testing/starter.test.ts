// The kit's starter helpers against this repository's own starter (bootstrap/getty-bun.sh,
// or .ps1 under GETTY_BUN_TEST_STARTER on Windows): a ready slot without a download, a run
// through the starter, the exit-2 rule. Nothing is downloaded; nothing touches the real ~/.getty.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanupAll, readySlot, sandbox, starter, starterCmd, starterKind, status } from "../../src/testing/index.js";

afterEach(cleanupAll);
const ROOT = join(import.meta.dir, "..", "..");
const IS_WIN = process.platform === "win32";
// Rows that launch the real starter (PowerShell, then Bun) get this instead of bun:test's 5 s: on
// a slow Windows host without AVX2 they took 2-9.4 s each, the slowest being the second `run` row.
const STARTER_TEST_MS = 60_000;

describe("starterKind and starterCmd", () => {
  test("the environment variable selects the shell, read at the call; a wrong value throws", () => {
    expect(starterKind({})).toBe(IS_WIN ? "powershell" : "sh");
    expect(starterKind({ GETTY_BUN_TEST_STARTER: " pwsh " })).toBe("pwsh");
    expect(() => starterKind({ GETTY_BUN_TEST_STARTER: "zsh" })).toThrow(/must be sh, powershell or pwsh/);
  });
  test("the command line of each shell", () => {
    expect(starterCmd("/p", ["status"], "sh")).toEqual(["sh", join("/p", "bootstrap", "getty-bun.sh"), "status"]);
    const ps = starterCmd("/p", ["status"], "pwsh");
    expect(ps.slice(0, 7)).toEqual(["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]);
    expect(ps.at(-2)).toBe(join("/p", "bootstrap", "getty-bun.ps1"));
  });
});

describe("the starter in a sandbox", () => {
  test("status names the slot inside the sandbox's GETTY_HOME; missing before readySlot", async () => {
    const sb = await sandbox({ root: ROOT });
    const s = await status(sb);
    expect(s.state).toBe("missing");
    expect(s.slot!.startsWith(sb.home)).toBe(true);
    expect(existsSync(s.slot!)).toBe(false);
  }, STARTER_TEST_MS);

  test("readySlot makes the slot ready without a download; bin/bun is this Bun", async () => {
    const sb = await sandbox({ root: ROOT });
    const slot = await readySlot(sb);
    expect(slot.startsWith(sb.home)).toBe(true);
    expect((await status(sb)).state).toBe("ready");
    const exe = join(slot, "bin", IS_WIN ? "bun.exe" : "bun");
    if (!IS_WIN) expect(lstatSync(exe).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(join(slot, "receipt.json"), "utf8"))).toMatchObject({ target: (await status(sb)).target });
  }, STARTER_TEST_MS);

  test("run executes an entry on the ready slot's Bun, with the sandbox's HOME, from the sandbox's cwd", async () => {
    const sb = await sandbox({ root: ROOT });
    await readySlot(sb);
    const r = await starter(sb, ["run", "test/fixtures/testing/probe.ts", "a b", "-x"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ args: ["a b", "-x"], home: sb.userHome, gettyHome: sb.home, cwd: sb.cwd, keep: null });
  }, STARTER_TEST_MS);

  test("an env value of null removes the variable for one call", async () => {
    const sb = await sandbox({ root: ROOT, extraEnv: { KEEP_ME: "1" } });
    await readySlot(sb);
    const probe = (o?: Parameters<typeof starter>[2]) => starter(sb, ["run", "test/fixtures/testing/probe.ts"], o);
    expect(JSON.parse((await probe()).out).keep).toBe("1");
    expect(JSON.parse((await probe({ env: { KEEP_ME: null } })).out).keep).toBeNull();
  }, STARTER_TEST_MS);

  // a sh script as the fake starter: not run on Windows, where the kind is PowerShell
  test.skipIf(IS_WIN)("a starter that exits 2 is an error of the test, except on run, whose code is the entry's", async () => {
    const sb = await sandbox({ root: ROOT });
    const fake = join(sb.tmp, "fake");
    await mkdir(join(fake, "bootstrap"), { recursive: true });
    await writeFile(join(fake, "bootstrap", "getty-bun.sh"), "exit 2\n");
    const sbFake = { ...sb, root: fake };
    await expect(starter(sbFake, ["status"], { kind: "sh" })).rejects.toThrow(/exited 2 \(a starter never exits 2\)/);
    expect((await starter(sbFake, ["run", "x.ts"], { kind: "sh" })).code).toBe(2);
    expect((await starter(sb, ["run"])).code).toBe(1); // no entry: one getty-bun line, exit 1
  }, STARTER_TEST_MS);
});
