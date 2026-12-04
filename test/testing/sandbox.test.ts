// The kit's sandbox, environment and process helpers: isolation from the developer's real
// HOME and GETTY_HOME, cleanup, and bounded runs.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEnv, cleanupAll, pathWithoutBun, run, sandbox, scopedDirs, track, useMirror } from "../../src/testing/index.js";

afterEach(cleanupAll);
const ROOT = join(import.meta.dir, "..", "..");
const printEnv = [process.execPath, "-e", "console.log(JSON.stringify(process.env))"];

describe("sandbox", () => {
  test("every path of the run is inside one temporary directory, except the plugin root", async () => {
    const sb = await sandbox({ root: ROOT });
    expect(realpathSync.native(sb.tmp).startsWith(realpathSync.native(tmpdir()))).toBe(true);
    for (const p of [sb.home, sb.userHome, sb.cwd]) expect(p.startsWith(sb.tmp)).toBe(true);
    expect(sb.root).toBe(ROOT);
    expect(sb.cwd).not.toBe(sb.root);
    expect(existsSync(sb.userHome) && existsSync(sb.cwd)).toBe(true);
    expect(existsSync(sb.home)).toBe(false); // GETTY_HOME is the starter's to create
    for (const dir of Object.values(scopedDirs(sb.tmp))) expect(existsSync(dir)).toBe(true);
  });

  test("a child sees the sandbox's HOME, GETTY_HOME and CODEX_HOME, not the real ones", async () => {
    const sb = await sandbox({ root: ROOT, extraEnv: { MY_EXTRA: "1" } });
    const r = await run(printEnv, { env: sb.env, cwd: sb.cwd });
    const seen = JSON.parse(r.out) as Record<string, string>;
    expect(seen.HOME).toBe(sb.userHome);
    expect(seen.USERPROFILE).toBe(sb.userHome);
    expect(seen.GETTY_HOME).toBe(sb.home);
    expect(seen.CODEX_HOME).toBe(join(sb.userHome, ".codex"));
    expect(seen.MY_EXTRA).toBe("1");
    expect(seen.GETTY_BUN_MIRROR).toBeUndefined();
    expect(seen.HOME).not.toBe(process.env.HOME);
  });

  test("GETTY_* and BUN_INSTALL of the test process do not leak, PATH has no bun", async () => {
    const saved = { g: process.env.GETTY_BUN_LOCK_WAIT, b: process.env.BUN_INSTALL };
    process.env.GETTY_BUN_LOCK_WAIT = "1";
    process.env.BUN_INSTALL = "/nonexistent";
    try {
      const sb = await sandbox({ root: ROOT });
      expect(sb.env.GETTY_BUN_LOCK_WAIT).toBeUndefined();
      expect(sb.env.BUN_INSTALL).toBeUndefined();
    } finally {
      if (saved.g === undefined) delete process.env.GETTY_BUN_LOCK_WAIT; else process.env.GETTY_BUN_LOCK_WAIT = saved.g;
      if (saved.b === undefined) delete process.env.BUN_INSTALL; else process.env.BUN_INSTALL = saved.b;
    }
    for (const dir of pathWithoutBun().split(process.platform === "win32" ? ";" : ":").filter(Boolean)) {
      expect(existsSync(join(dir, "bun"))).toBe(false);
    }
  });

  test("useMirror sets and removes GETTY_BUN_MIRROR and keeps extraEnv", async () => {
    const sb = await sandbox({ root: ROOT, extraEnv: { MY_EXTRA: "1" } });
    useMirror(sb, "http://127.0.0.1:9");
    expect(sb.env).toMatchObject({ GETTY_BUN_MIRROR: "http://127.0.0.1:9", MY_EXTRA: "1" });
    useMirror(sb, null);
    expect(sb.env.GETTY_BUN_MIRROR).toBeUndefined();
    expect(sb.env.MY_EXTRA).toBe("1");
    expect(buildEnv(sb, { A: "b" }).A).toBe("b");
  });
});

describe("cleanup", () => {
  test("cleanupAll removes the sandbox, runs tracked functions last in first out, and survives a failing one", async () => {
    const sb = await sandbox({ root: ROOT });
    const order: number[] = [];
    track(() => void order.push(1));
    track(() => {
      throw new Error("boom");
    });
    track(() => void order.push(3));
    await cleanupAll();
    expect(order).toEqual([3, 1]);
    expect(existsSync(sb.tmp)).toBe(false);
  });
});

describe("run", () => {
  const env = { PATH: process.env.PATH ?? "" };
  test("captures stdout, stderr and the exit code, UTF-8", async () => {
    const r = await run([process.execPath, "-e", 'process.stdout.write("Grüße"); process.stderr.write("e"); process.exit(3)'], { env });
    expect({ code: r.code, out: r.out, err: r.err, timedOut: r.timedOut }).toEqual({ code: 3, out: "Grüße", err: "e", timedOut: false });
  });
  test("stdin text and bytes arrive", async () => {
    const cat = [process.execPath, "-e", "process.stdout.write(await Bun.stdin.text())"];
    expect((await run(cat, { env, stdin: "Grüße" })).out).toBe("Grüße");
    expect((await run(cat, { env, stdin: new TextEncoder().encode("bytes") })).out).toBe("bytes");
  });
  test("keepStdinOpen: a child that reads one line ends while the pipe is still open", async () => {
    const readLine = [process.execPath, "-e", 'for await (const c of Bun.stdin.stream()) { process.stdout.write(new TextDecoder().decode(c)); break; }'];
    const r = await run(readLine, { env, stdin: "one\n", keepStdinOpen: true, timeoutMs: 15_000 });
    expect({ out: r.out, timedOut: r.timedOut }).toEqual({ out: "one\n", timedOut: false });
  });
  test("a child that runs too long is killed and reported as timed out", async () => {
    const r = await run([process.execPath, "-e", "setTimeout(() => {}, 60000)"], { env, timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(r.ms).toBeLessThan(20_000);
  });
});
