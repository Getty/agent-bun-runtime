// The conformance suite against a sample consumer (test/fixtures/testing), both modes, both
// hosts; and against deliberately wrong consumers, in a child `bun test`, to show that the
// suite fails where it must. The CRLF scenario is skipped off Windows (the skip is the
// evidence: its name carries the reason).
import { describe, expect, test } from "bun:test";
import { posix, win32 } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conformance } from "../../src/testing/index.js";
import { entryForStarter } from "../../src/testing/starter.js";
import { EVENTS, options } from "../fixtures/testing/options.js";

const REPO = join(import.meta.dir, "..", "..");
const HOOK = join(import.meta.dir, "..", "fixtures", "testing", "hook.ts");

for (const host of ["claude-code", "codex"] as const) {
  conformance({
    name: "sample consumer",
    host,
    events: EVENTS[host],
    entry: HOOK,
    options: (argv) => options(argv),
    hosts: ["claude-code", "codex"],
    onFailure: "silent",
    maxInputBytes: () => 64 * 1024,
  });
}

// an entry that serves one host returns null for the other's arguments, which the suite checks
conformance({
  name: "sample consumer, one host",
  host: "codex",
  events: ["SessionStart"],
  options: (argv) => (argv[0] === "codex" ? options(argv) : null),
});

// the same entry through the real starter, on a ready slot (a link to this Bun)
conformance({
  name: "sample consumer through the starter",
  host: "claude-code",
  events: ["SessionStart", "PreToolUse", "PreCompact"],
  entry: HOOK,
  via: "starter",
  root: REPO,
  onFailure: "silent",
  maxInputBytes: () => 64 * 1024,
});

async function child(source: string, env: Record<string, string> = {}, args: string[] = []): Promise<{ code: number | null; text: string }> {
  const dir = await mkdtemp(join(tmpdir(), "abr-conformance-"));
  try {
    const file = join(dir, "wrong.test.ts");
    await writeFile(file, source);
    const proc = Bun.spawn({
      cmd: [process.execPath, "test", file, ...args],
      cwd: dir,
      env: { ...process.env, ...env, NODE_ENV: "test" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code: await proc.exited, text: out + err };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const head = `import { conformance } from ${JSON.stringify(join(REPO, "src/testing/index.js"))};
import { EVENTS, options } from ${JSON.stringify(join(REPO, "test/fixtures/testing/options.js"))};
const HOOK = ${JSON.stringify(HOOK)};
`;

describe("the suite fails a consumer that does not conform", () => {
  test("an entry that fails with another policy than it declares", async () => {
    const r = await child(
      `${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: HOOK, onFailure: "closed" });`,
      { ABR_SAMPLE_ON_FAILURE: "silent" },
    );
    expect(r.code).not.toBe(0);
    expect(r.text).toContain("expected the failure exit 2 (onFailure closed), got 0");
  }, 60_000);

  test("an entry with a larger input bound than it declares", async () => {
    const r = await child(
      `${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: HOOK, onFailure: "silent", maxInputBytes: () => 1024 });`,
      { ABR_SAMPLE_MAX_INPUT: "65536" },
    );
    expect(r.code).not.toBe(0);
    expect(r.text).toMatch(/input over maxInputBytes \(1024\)/);
  }, 60_000);

  test("options of another host than declared", async () => {
    const r = await child(`${head}conformance({ host: "codex", events: ["SessionStart"], options: (argv) => options(["claude-code", ...argv.slice(1)]) });`);
    expect(r.code).not.toBe(0);
  }, 60_000);

  test("an entry that does not exist", async () => {
    const r = await child(`${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: "/nonexistent/hook.js" });`);
    expect(r.code).not.toBe(0);
  }, 60_000);

  test("nothing to test, an event the host lacks and a relative entry throw at definition", async () => {
    expect((await child(`${head}conformance({ host: "codex", events: ["SessionStart"] });`)).code).not.toBe(0);
    expect((await child(`${head}conformance({ host: "codex", events: ["PreCompact"], options });`)).code).not.toBe(0);
    const relative = await child(`${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: "dist/hook.js" });`);
    expect(relative.code).not.toBe(0);
    expect(relative.text).toContain("`entry` must be an absolute path");
  }, 60_000);

  test("refused compaction text is a scenario of its own: empty, blank, a brace, a brace after white space", async () => {
    const r = await child(
      `${head}conformance({ host: "claude-code", events: ["PreCompact"], options, hosts: ["claude-code", "codex"] });`,
      {},
      ["-t", "compaction-instructions with"],
    );
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/\b4 pass\b/);
  }, 60_000);

  test("a hook that fails silently on valid input (onFailure silent: exit 0, empty stdout, one stderr line)", async () => {
    const r = await child(`${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: HOOK, onFailure: "silent", maxInputBytes: () => 65536 });`, {
      ABR_SAMPLE_THROW: "1",
    });
    expect(r.code).not.toBe(0);
    expect(r.text).toContain("the hook failed on valid input and ended with exit 0: agent-bun-runtime: HANDLER_FAILED:");
  }, 60_000);

  test("options that serve the other host too, though the entry declares one", async () => {
    const r = await child(`${head}conformance({ host: "claude-code", events: ["SessionStart"], options });`);
    expect(r.code).not.toBe(0);
    expect(r.text).toContain("the options of the host claude-code return null for the arguments of codex");
  }, 60_000);
});

describe("the suite and the test file's own cleanup", () => {
  const sandboxHead = `import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cleanupAll, conformance, sandbox } from ${JSON.stringify(join(REPO, "src/testing/index.js"))};
import { options } from ${JSON.stringify(join(REPO, "test/fixtures/testing/options.js"))};
const HOOK = ${JSON.stringify(HOOK)};
`;
  const suite = `conformance({ host: "claude-code", events: ["SessionStart", "PreCompact"], entry: HOOK, options, hosts: ["claude-code", "codex"], onFailure: "silent", maxInputBytes: () => 65536 });`;

  test("afterEach(cleanupAll) in the file of the suite does not remove the suite's sandbox", async () => {
    const r = await child(`${sandboxHead}afterEach(cleanupAll);\n${suite}`);
    expect(r.text).not.toContain("ENOENT");
    expect(r.code).toBe(0);
  }, 90_000);

  test("the end of the suite does not remove a sandbox of the test file", async () => {
    const r = await child(`${sandboxHead}afterAll(cleanupAll);
let mine = "";
test("made before the suite", async () => {
  mine = (await sandbox({ root: process.cwd() })).tmp;
});
${suite}
test("still there after the suite", () => {
  expect(existsSync(mine)).toBe(true);
  console.log("the sandbox of the file survived the suite");
});`);
    expect(r.text).toContain("the sandbox of the file survived the suite");
    expect(r.code).toBe(0);
  }, 90_000);
});

describe("the entry in starter mode", () => {
  test("is root-relative with a slash; a relative entry and one outside the root throw", () => {
    expect(entryForStarter("/p/plugin", "/p/plugin/dist/hook.js", posix)).toBe("dist/hook.js");
    expect(entryForStarter("C:\\p\\plugin", "C:\\p\\plugin\\dist\\hook.js", win32)).toBe("dist/hook.js");
    expect(() => entryForStarter("/p/plugin", "dist/hook.js", posix)).toThrow(/must be an absolute path/);
    expect(() => entryForStarter("/p/plugin", "/p/other/hook.js", posix)).toThrow(/outside the plugin root/);
    expect(() => entryForStarter("C:\\p\\plugin", "C:\\p\\other\\hook.js", win32)).toThrow(/outside the plugin root/);
  });

  test("on Windows an entry on another drive is outside the root (relative() gives it back absolute)", () => {
    expect(win32.relative("C:\\p\\plugin", "D:\\x\\hook.js")).toBe("D:\\x\\hook.js");
    expect(() => entryForStarter("C:\\p\\plugin", "D:\\x\\hook.js", win32)).toThrow(/outside the plugin root/);
    expect(() => entryForStarter("C:\\p\\plugin", "\\\\server\\share\\hook.js", win32)).toThrow(/outside the plugin root/);
  });
});

describe("the CRLF scenario", () => {
  test.skipIf(process.platform === "win32")("is registered as a skip with its reason off Windows", async () => {
    const r = await child(`${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: HOOK, onFailure: "silent", maxInputBytes: () => 65536 });`);
    expect(r.code).toBe(0);
    expect(r.text).toContain("[getty-bun-testing] SKIP SessionStart: input with CRLF line breaks");
    expect(r.text).toContain("not checked off Windows");
  }, 60_000);
});
