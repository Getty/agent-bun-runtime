// The test kit stays out of a consumer's hook bundle (K0 measurement B and C as a standing
// check): the tarball of `bun pm pack`, installed into a scratch consumer, bundled with
// `bun build --target=bun`.
//
//   GETTY_BUN_TEST_GATE=1 bun test ./test/gate/testing-isolation.test.ts
//
// Skipped (one test named with the reason) unless GETTY_BUN_TEST_GATE=1. Needs no fixture
// archives and no starter; it needs `bun pm pack` and `bun install` of a file: tarball,
// offline (the registry is pointed at a dead address). Temporary directories carry the
// prefix abr-isolation- and go in this file's afterAll.
//
// What it proves: a hook entry that imports the package root and a codec bundles to the same
// bytes with and without the kit in the package, and the bundle holds neither bun:test nor a
// kit symbol; an entry that does import the kit bundles with bun:test left external. It does
// not prove a consumer's own bundle: each consumer's own CI compares that byte for byte.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, cp } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTree } from "../../src/testing/env.js";
import { run } from "../../src/testing/index.js";

const GATE = process.env.GETTY_BUN_TEST_GATE === "1";
const REPO = join(import.meta.dir, "..", "..");
const BOUND_MS = 300_000;

if (!GATE) {
  test.skip("testing isolation gate skipped: set GETTY_BUN_TEST_GATE=1 to pack, install and bundle", () => {});
}

const HOOK_ENTRY = `import { main } from "@getty/agent-bun-runtime";
import { claudeCode } from "@getty/agent-bun-runtime/claude-code";
import { codex } from "@getty/agent-bun-runtime/codex";
process.exit(await main({ codec: process.argv[2] === "codex" ? codex : claudeCode, handler: () => ({ kind: "no-decision" }), onFailure: "silent" }));
`;
const TEST_ENTRY = `import { conformance, hostInput, sandbox } from "@getty/agent-bun-runtime/testing";
export { conformance, hostInput, sandbox };
`;
const KIT_SYMBOLS = ["conformance", "hostInput", "expectHostOutput", "readySlot", "makeHostile", "pinMatches", "getty-bun-testing", "CLAUDE_CODE_INPUTS"];

// removeTree can wait 2 s for a held file, on top of the removal: more room than a hook's 5 s.
const CLEANUP_MS = 30_000;

describe.skipIf(!GATE)("the test kit and a hook bundle", () => {
  let tmp = "";
  let toolEnv: Record<string, string> = {};
  let withKit = "";
  let withoutKit = "";
  let withoutFlag = "";
  let kitEntry = "";
  let listing = "";

  async function sh(cmd: string[], cwd: string, env: Record<string, string>, what: string) {
    const r = await run(cmd, { env, cwd, timeoutMs: BOUND_MS });
    if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}): ${r.err}${r.out}`);
    return r;
  }

  // a consumer with the packed SDK installed; `prune` may change node_modules before the build
  async function consumer(name: string, tarball: string, entry: string, prune?: (modules: string) => Promise<void>): Promise<string> {
    const root = join(tmp, name);
    await mkdir(join(root, "src"), { recursive: true });
    await cp(tarball, join(root, "sdk.tgz"));
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ name: "abr-isolation-consumer", private: true, type: "module", dependencies: { "@getty/agent-bun-runtime": "file:./sdk.tgz" } }),
    );
    await writeFile(join(root, "src", "entry.ts"), entry);
    await sh([process.execPath, "install"], root, { ...toolEnv, BUN_CONFIG_REGISTRY: "http://127.0.0.1:9/" }, "bun install");
    if (prune) await prune(join(root, "node_modules", "@getty", "agent-bun-runtime"));
    const outfile = join(root, "bundle.js");
    await sh([process.execPath, "build", join("src", "entry.ts"), "--target=bun", "--outfile", outfile], root, toolEnv, "bun build");
    return outfile;
  }

  beforeAll(async () => {
    tmp = realpathSync.native(await mkdtemp(join(tmpdir(), "abr-isolation-")));
    const home = join(tmp, "home");
    await mkdir(home, { recursive: true });
    // bun (pack, install, build) runs with a temporary HOME and cache, never the real ones
    toolEnv = { ...(process.env as Record<string, string>), HOME: home, USERPROFILE: home, XDG_CACHE_HOME: join(tmp, "xdg") };
    const packDir = join(tmp, "pack");
    await mkdir(packDir);
    await sh([process.execPath, "pm", "pack", "--destination", packDir, "--quiet"], REPO, toolEnv, "bun pm pack");
    const tarballs = (await readdir(packDir)).filter((f) => f.endsWith(".tgz"));
    expect(tarballs).toHaveLength(1);
    const tarball = join(packDir, tarballs[0]!);
    listing = (await sh([process.execPath, "pm", "pack", "--dry-run"], REPO, toolEnv, "bun pm pack --dry-run")).out;
    withKit = await consumer("with-kit", tarball, HOOK_ENTRY);
    withoutKit = await consumer("without-kit", tarball, HOOK_ENTRY, (pkg) => rm(join(pkg, "dist", "testing"), { recursive: true, force: true }));
    // the kit is there, the installed package.json does not say sideEffects: false: tree-shaking must not be what keeps the kit out
    withoutFlag = await consumer("without-flag", tarball, HOOK_ENTRY, async (pkg) => {
      const file = join(pkg, "package.json");
      const manifest = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      expect(manifest.sideEffects).toBe(false);
      delete manifest.sideEffects;
      await writeFile(file, JSON.stringify(manifest));
    });
    kitEntry = await consumer("kit-entry", tarball, TEST_ENTRY);
  }, BOUND_MS);

  afterAll(async () => {
    if (tmp) await removeTree(tmp);
  }, CLEANUP_MS);

  test("the package ships dist/testing and nothing of test/ or src/", () => {
    expect(listing).toContain("dist/testing/index.js");
    expect(listing).toContain("dist/testing/index.d.ts");
    expect(listing).toContain("dist/testing/conformance.js");
    expect(listing).not.toMatch(/\btest\/fixtures\b|\bsrc\/|\.test\.ts/);
  });

  test("a hook bundle is byte-equal with and without the kit in the package", async () => {
    const a = await Bun.file(withKit).bytes();
    const b = await Bun.file(withoutKit).bytes();
    expect(a.length).toBeGreaterThan(1000);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  test("a hook bundle is byte-equal when the package does not declare sideEffects: false", async () => {
    const a = await Bun.file(withKit).bytes();
    const b = await Bun.file(withoutFlag).bytes();
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  test("a hook bundle holds neither bun:test nor a symbol of the kit", async () => {
    const text = await Bun.file(withKit).text();
    expect(text).not.toContain("bun:test");
    for (const symbol of KIT_SYMBOLS) expect(text).not.toContain(symbol);
  });

  test("an entry that imports the kit builds, with bun:test left external", async () => {
    const text = await Bun.file(kitEntry).text();
    expect(text).toContain('"bun:test"');
    expect(text).toContain("hostInput");
    expect(text).toMatch(/from\s*"bun:test"|require\("bun:test"\)|import\s*"bun:test"/);
  });
});
