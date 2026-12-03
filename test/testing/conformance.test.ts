// The conformance suite against a sample consumer (test/fixtures/testing), both modes, both
// hosts; and against deliberately wrong consumers, in a child `bun test`, to show that the
// suite fails where it must. The CRLF scenario is skipped off Windows (the skip is the
// evidence: its name carries the reason).
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conformance } from "../../src/testing/index.js";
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
    onFailure: "silent",
    maxInputBytes: () => 64 * 1024,
  });
}

// the same entry through the real starter, on a ready slot (a link to this Bun)
conformance({
  name: "sample consumer through getty-bun.sh",
  host: "claude-code",
  events: ["SessionStart", "PreToolUse", "PreCompact"],
  entry: HOOK,
  via: "starter",
  root: REPO,
  onFailure: "silent",
  maxInputBytes: () => 64 * 1024,
});

async function child(source: string, env: Record<string, string> = {}): Promise<{ code: number | null; text: string }> {
  const dir = await mkdtemp(join(tmpdir(), "abr-conformance-"));
  try {
    const file = join(dir, "wrong.test.ts");
    await writeFile(file, source);
    const proc = Bun.spawn({
      cmd: [process.execPath, "test", file],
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

  test("nothing to test, and an event the host lacks, throw at definition", async () => {
    expect((await child(`${head}conformance({ host: "codex", events: ["SessionStart"] });`)).code).not.toBe(0);
    expect((await child(`${head}conformance({ host: "codex", events: ["PreCompact"], options });`)).code).not.toBe(0);
  }, 60_000);
});

describe("the CRLF scenario", () => {
  test.skipIf(process.platform === "win32")("is registered as a skip with its reason off Windows", async () => {
    const r = await child(`${head}conformance({ host: "claude-code", events: ["SessionStart"], entry: HOOK, onFailure: "silent", maxInputBytes: () => 65536 });`);
    expect(r.code).toBe(0);
    expect(r.text).toContain("[getty-bun-testing] SKIP SessionStart: input with CRLF line breaks");
  }, 60_000);
});
