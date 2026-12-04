// The kit's archive server, hostile project and pin check.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  archivePath,
  cleanupAll,
  hostileEnv,
  makeHostile,
  markersLeft,
  pinMatches,
  run,
  sandbox,
  startServer,
  type FixtureServer,
} from "../../src/testing/index.js";

afterEach(cleanupAll);
const ROOT = join(import.meta.dir, "..", "..");

describe("startServer", () => {
  const zip = new Uint8Array(1000).fill(7);
  const path = archivePath("1.4.5", "linux-x64");
  const servers: FixtureServer[] = [];
  const start = (...a: Parameters<typeof startServer>) => {
    const s = startServer(...a);
    servers.push(s);
    return s;
  };
  afterEach(() => {
    for (const s of servers.splice(0)) s.stop();
  });

  test("serves a route, counts requests, 404 for the rest", async () => {
    const s = start({ [path]: zip });
    expect(path).toBe("/bun-v1.4.5/bun-linux-x64.zip");
    expect((await fetch(s.url + path)).status).toBe(200);
    expect((await fetch(s.url + "/nothing")).status).toBe(404);
    expect({ total: s.total(), archives: s.archives(), count: s.count(path), bytes: s.bytesServed() }).toEqual({ total: 2, archives: 1, count: 1, bytes: 1000 });
  });

  test("ranges: 206 with the rest, 416 at the end", async () => {
    const s = start({ [path]: zip }, { ranges: true });
    const part = await fetch(s.url + path, { headers: { range: "bytes=900-" } });
    expect([part.status, (await part.arrayBuffer()).byteLength]).toEqual([206, 100]);
    expect((await fetch(s.url + path, { headers: { range: "bytes=1000-" } })).status).toBe(416);
    expect(s.requests.map((r) => r.status)).toEqual([206, 416]);
  });

  test("a stalled cut hands over the bytes before it and reports it", async () => {
    const s = start({ [path]: zip }, { cut: { afterBytes: 10, mode: "stall" } });
    const res = await fetch(s.url + path);
    const reader = res.body!.getReader();
    expect((await reader.read()).value!.length).toBe(10);
    await s.cutReached();
    expect(s.bytesServed()).toBe(10);
    await reader.cancel();
  });
});

describe("hostile project", () => {
  test("the attack fires under a bare Bun (control) and is described by its markers", async () => {
    const sb = await sandbox({ root: ROOT });
    const h = await makeHostile(sb.tmp);
    expect(markersLeft(h)).toEqual([]);
    const entry = join(sb.tmp, "entry.ts");
    await writeFile(entry, "console.log('entry ran')\n");
    const r = await run([process.execPath, entry], { env: hostileEnv(sb.env, h), cwd: h.cwd });
    expect(r.out).toContain("entry ran");
    expect(markersLeft(h).sort()).toEqual([h.bunfigMarker, h.optionsMarker].sort());
  });

  test("hostileEnv sets BUN_OPTIONS and drops NODE_ENV", async () => {
    const sb = await sandbox({ root: ROOT });
    const h = await makeHostile(sb.tmp);
    const env = hostileEnv({ ...sb.env, NODE_ENV: "test" }, h);
    expect(env.BUN_OPTIONS).toBe(h.bunOptions);
    expect("NODE_ENV" in env).toBe(false);
  });
});

describe("pinMatches", () => {
  const block = (version: string, platforms?: string) =>
    `#!/bin/sh\n# >>> getty-bun pin: generated, do not edit >>>\n# version ${version}\n${platforms === undefined ? "" : `# platforms ${platforms}\n`}# target linux-x64 a b c\n# <<< getty-bun pin <<<\n`;

  async function plugin(gettyBun: unknown, starters: Record<string, string>): Promise<string> {
    const sb = await sandbox({ root: ROOT });
    const dir = join(sb.tmp, "plugin");
    await mkdir(join(dir, "bootstrap"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "p", gettyBun }));
    for (const [name, text] of Object.entries(starters)) await writeFile(join(dir, "bootstrap", name), text);
    return join(dir, "package.json");
  }
  const V = Bun.version;

  test("a matching plugin passes", async () => {
    pinMatches(await plugin({ contractVersion: 1, bunVersion: V }, { "getty-bun.sh": block(V), "getty-bun.ps1": block(V) }));
  });

  test("the starters of this repository carry the pin of its harness Bun", async () => {
    const pkg = await plugin({ contractVersion: 1, bunVersion: V }, {});
    pinMatches(pkg, { starters: [join(ROOT, "bootstrap", "getty-bun.sh"), join(ROOT, "bootstrap", "getty-bun.ps1")] });
  });

  test("this repository has no gettyBun object: it is the provider", () => {
    expect(() => pinMatches(join(ROOT, "package.json"))).toThrow(/has no "gettyBun" object/);
  });

  test("platforms declared and equal", async () => {
    pinMatches(await plugin({ contractVersion: 1, bunVersion: V, platforms: ["linux", "darwin"] }, { "getty-bun.sh": block(V, "linux darwin") }));
  });

  test("every finding is named", async () => {
    const pkg = await plugin({ contractVersion: 2, bunVersion: "1.4", extra: 1 }, { "getty-bun.sh": block("9.9.9"), "getty-bun.ps1": "no pin block\n" });
    let message = "";
    try {
      pinMatches(pkg);
    } catch (e) {
      message = String(e);
    }
    for (const part of ["gettyBun.extra is not a field", "contractVersion is 2", 'bunVersion is "1.4"', 'pin version is "9.9.9"', "getty-bun.ps1 has no pin block"]) {
      expect(message).toContain(part);
    }
  });

  test("a pin that differs from the starter, a platforms line the package does not declare, the running Bun", async () => {
    const ok = { contractVersion: 1, bunVersion: V };
    const differs = await plugin(ok, { "getty-bun.sh": block("0.0.1") });
    expect(() => pinMatches(differs)).toThrow(/pin version is "0.0.1"/);
    const extra = await plugin(ok, { "getty-bun.sh": block(V, "linux") });
    expect(() => pinMatches(extra)).toThrow(/pin platforms line is "# platforms linux", expected null/);
    const other = await plugin({ contractVersion: 1, bunVersion: "0.0.1" }, { "getty-bun.sh": block("0.0.1") });
    expect(() => pinMatches(other)).toThrow(/the running Bun is/);
    pinMatches(other, { runningBun: false });
  });

  test("an invalid platforms is one finding, not one more per starter", async () => {
    const bad = await plugin({ contractVersion: 1, bunVersion: V, platforms: ["linux", "plan9"] }, { "getty-bun.sh": block(V, "linux plan9"), "getty-bun.ps1": block(V, "linux plan9") });
    let message = "";
    try {
      pinMatches(bad);
    } catch (e) {
      message = String(e);
    }
    expect(message).toContain("gettyBun.platforms is");
    expect(message).not.toContain("pin platforms line");
  });

  test("no starter, a missing package.json", async () => {
    const none = await plugin({ contractVersion: 1, bunVersion: V }, {});
    expect(() => pinMatches(none)).toThrow(/no starter found/);
    expect(() => pinMatches("/nonexistent/package.json")).toThrow(/cannot read/);
  });
});
