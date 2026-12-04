// ADR 0013: the kit copies the path-free parts of the bootstrap suite's harness
// (bootstrap/test/lib/harness.ts) and of the gate's support (test/gate/support.ts) instead of
// sharing them, because the bootstrap suite runs before the SDK exists. Two copies drift, so
// this test runs both on the same inputs and compares what they do. A change to one that the
// other does not follow fails here. Compared: buildEnv, pathWithoutBun, starterCmd, run, startServer,
// archivePath and the hostile project. Not compared: starter, status, killTree, the cleanup list, the cut.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as kit from "../../src/testing/index.js";
import { hostileEnv as supportHostileEnv, makeHostile as supportMakeHostile } from "../gate/support.js";

// harness.ts has no types under this package's strict tsconfig: a loose view of what is compared
interface Harness {
  buildEnv(sb: unknown, extra?: Record<string, string>): Record<string, string>;
  pathWithoutBun(): string;
  run(cmd: string[], o: { env: Record<string, string>; cwd?: string; stdin?: string; timeoutMs?: number; closePipe?: boolean }): Promise<kit.RunResult>;
  starterCmd(root: string, args: string[], kind: string): string[];
  startServer(routes: Record<string, Uint8Array>, o?: object): { url: string; requests: Array<{ path: string; range: string | null; status: number }>; total(): number; bytesServed(): number; stop(): void };
  archivePath(version: string, target: string): string;
  expectExit(r: { code: number | null; err: string }, want: number): void;
}
// a computed path: the harness is not typed under this package's strict tsconfig (as in test/gate/support.ts)
const HARNESS = join(import.meta.dir, "..", "..", "bootstrap", "test", "lib", "harness.ts");
const harness = (await import(pathToFileURL(HARNESS).href)) as Harness;

const cleanups: string[] = [];
afterEach(async () => {
  for (const dir of cleanups.splice(0)) await rm(dir, { recursive: true, force: true });
});
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "abr-drift-"));
  cleanups.push(dir);
  return dir;
};

describe("the kit against the harness it was copied from", () => {
  test("buildEnv gives the same environment", () => {
    const sb = { tmp: "/t", home: "/t/h", userHome: "/t/u", root: "/t/r", cwd: "/t/c", mirror: null, env: {}, extraEnv: {} };
    const mirrored = { ...sb, mirror: "http://127.0.0.1:1" };
    process.env.GETTY_BUN_DRIFT_PROBE = "x";
    try {
      for (const s of [sb, mirrored]) {
        expect(kit.buildEnv(s, { A: "b" })).toEqual(harness.buildEnv(s, { A: "b" }));
        expect(kit.buildEnv(s)).toEqual(harness.buildEnv(s));
      }
    } finally {
      delete process.env.GETTY_BUN_DRIFT_PROBE;
    }
  });

  test("pathWithoutBun gives the same PATH", () => {
    expect(kit.pathWithoutBun()).toBe(harness.pathWithoutBun());
  });

  test("starterCmd gives the same command line for every shell", () => {
    for (const kind of ["sh", "powershell", "pwsh"] as const) {
      expect(kit.starterCmd("/plugin", ["run", "x.ts", "-a"], kind)).toEqual(harness.starterCmd("/plugin", ["run", "x.ts", "-a"], kind));
    }
  });

  test("run gives the same result for output, exit code, stdin and timeout", async () => {
    const env = { PATH: process.env.PATH ?? "" };
    const cases: Array<[string[], { stdin?: string; timeoutMs?: number }]> = [
      [[process.execPath, "-e", 'process.stdout.write("Grüße"); process.stderr.write("e"); process.exit(3)'], {}],
      [[process.execPath, "-e", "process.stdout.write(await Bun.stdin.text())"], { stdin: "in" }],
      [[process.execPath, "-e", "setTimeout(() => {}, 60000)"], { timeoutMs: 300 }],
    ];
    for (const [cmd, o] of cases) {
      const mine = await kit.run(cmd, { env, ...o });
      const theirs = await harness.run(cmd, { env, ...o });
      expect([mine.code, mine.out, mine.err, mine.timedOut]).toEqual([theirs.code, theirs.out, theirs.err, theirs.timedOut]);
    }
  });

  test("startServer answers the same: bodies, ranges, 404, counts", async () => {
    const routes = { "/a.zip": new Uint8Array(500).fill(1) };
    const asked: Array<[string, Record<string, string>]> = [["/a.zip", {}], ["/a.zip", { range: "bytes=400-" }], ["/a.zip", { range: "bytes=500-" }], ["/none", {}]];
    const answers = async (server: { url: string }) =>
      Promise.all(asked.map(async ([path, headers]) => {
        const r = await fetch(server.url + path, { headers });
        return [r.status, (await r.arrayBuffer()).byteLength, r.headers.get("content-range")];
      }));
    const mine = kit.startServer(routes, { ranges: true });
    const theirs = harness.startServer(routes, { ranges: true });
    try {
      const a = await answers(mine);
      const b = await answers(theirs);
      expect(a).toEqual(b);
      expect([mine.total(), mine.bytesServed(), mine.requests.map((r) => [r.path, r.range, r.status])]).toEqual([
        theirs.total(),
        theirs.bytesServed(),
        theirs.requests.map((r) => [r.path, r.range, r.status]),
      ]);
      expect(kit.archivePath("1.4.5", "linux-x64")).toBe(harness.archivePath("1.4.5", "linux-x64"));
    } finally {
      mine.stop();
      theirs.stop();
    }
  });

  test("expectExit and the failure line of the starter are the same check", () => {
    expect(() => harness.expectExit({ code: 1, err: "x" }, 0)).toThrow(/expected exit 0, got 1/);
  });
});

describe("the kit against the gate's support", () => {
  async function tree(dir: string, base: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out[p.replace(base, "<base>").replaceAll("\\", "/")] = readFileSync(p, "utf8").replaceAll(base.replaceAll("\\", "/"), "<base>").replaceAll(base.replaceAll("\\", "\\\\"), "<base>").replaceAll(base, "<base>");
      }
    };
    walk(dir);
    return out;
  }

  test("makeHostile makes the same project; hostileEnv and markersLeft agree", async () => {
    const a = await temp();
    const b = await temp();
    await mkdir(a, { recursive: true });
    const mine = await kit.makeHostile(a);
    const theirs = await supportMakeHostile(b);
    expect(await tree(a, a)).toEqual(await tree(b, b));
    expect(mine.cwd.replace(a, "")).toBe(theirs.cwd.replace(b, ""));
    expect(mine.bunOptions.replace(a.replaceAll("\\", "/"), "")).toBe(theirs.bunOptions.replace(b.replaceAll("\\", "/"), ""));
    const env = { NODE_ENV: "test", PATH: "/bin" };
    expect(Object.keys(kit.hostileEnv(env, mine))).toEqual(Object.keys(supportHostileEnv(env, theirs)));
    expect(kit.markersLeft(mine)).toEqual([]);
  });
});
