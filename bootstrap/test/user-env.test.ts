// ADR 0014: the starter keeps the user's values of the variables it removes from Bun's
// environment as GETTY_BUN_ORIG_<name>, marked by GETTY_BUN_ENV_SAVED=1, so a target the entry
// starts later can get them back (the SDK's restoreUserEnv). Bun's own view stays cleaned
// (hostile-cwd.test.ts); this file checks what the entry sees of the copies.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/user-env.test.ts

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { IS_WIN, STARTER, cleanupAll, expectExit, install, sandbox, startServer, starter, track, realRoutes } from "./lib/harness";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const NAMES = [
  "BUN_OPTIONS",
  "BUN_INSPECT_PRELOAD",
  "BUN_INSPECT",
  "BUN_INSPECT_CONNECT_TO",
  "NODE_PATH",
  "NODE_COMPILE_CACHE",
  "BUN_INTERNAL_WEBVIEW_HOST",
  "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
] as const;

// what the entry sees: the variables, their copies and the marker, null when unset
const ENTRY = `const names = ${JSON.stringify(NAMES)};
const e = process.env;
process.stdout.write(JSON.stringify({
  saved: e.GETTY_BUN_ENV_SAVED ?? null,
  orig: Object.fromEntries(names.map((n) => [n, e["GETTY_BUN_ORIG_" + n] ?? null])),
  live: Object.fromEntries(names.map((n) => [n, e[n] ?? null])),
}) + "\\n");
`;

// values the entry's Bun must not act on: nothing here runs, the starter only copies them. Spaces,
// quotes, $ and backquotes check that the copy is byte for byte (a Windows path has no quotes).
const USER: Record<string, string> = {
  BUN_OPTIONS: IS_WIN ? "--smol --preload C:/not/there.ts" : `--smol --preload "/not/there.ts" $HOME \`id\` 'x'`,
  BUN_INSPECT_PRELOAD: "/not/there-inspect.ts",
  BUN_INSPECT: "ws+unix:///not/there.sock",
  BUN_INSPECT_CONNECT_TO: "/not/there-connect.sock",
  NODE_PATH: "/not/there/node-path",
  NODE_COMPILE_CACHE: "/not/there/compile-cache",
  BUN_INTERNAL_WEBVIEW_HOST: "1",
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: "/not/there/transpiler-cache",
};

async function setup() {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  await writeFile(join(sb.root, "entries", "userenv.ts"), ENTRY);
  return { server, sb };
}

function none(): Record<string, string | null> {
  return Object.fromEntries(NAMES.map((n) => [n, null]));
}

/** The copies as the entry must see them, given what the caller had set. */
function copies(set: Record<string, string>): Record<string, string | null> {
  return { ...none(), ...set };
}

const UNSET: Record<string, null> = Object.fromEntries(NAMES.map((n) => [n, null]));

describe(`the user's environment is kept for the entry (ADR 0014) [${STARTER}]`, () => {
  test("installing first run: the entry sees every set variable as GETTY_BUN_ORIG_<name>, byte for byte, and the marker", async () => {
    const { server, sb } = await setup();
    const r = await starter(sb, ["run", "entries/userenv.ts"], { env: { ...UNSET, ...USER } });
    expect(server.archives(), "this run did not install").toBe(1);
    expectExit(r, 0);
    const seen = JSON.parse(r.out);
    expect(seen.saved, r.err).toBe("1");
    expect(seen.orig, r.err).toEqual(copies(USER));
    // Bun's view stays cleaned: six removed, the transpiler cache off
    expect(seen.live, r.err).toEqual({ ...none(), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
  });

  test("fast path: the same", async () => {
    const { server, sb } = await setup();
    await install(sb);
    const requests = server.total();
    const r = await starter(sb, ["run", "entries/userenv.ts"], { env: { ...UNSET, ...USER } });
    expect(server.total(), "the fast path made a request").toBe(requests);
    expectExit(r, 0);
    const seen = JSON.parse(r.out);
    expect(seen.saved, r.err).toBe("1");
    expect(seen.orig, r.err).toEqual(copies(USER));
    expect(seen.live, r.err).toEqual({ ...none(), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
  });

  test("a variable the caller did not set has no copy; the marker is still set", async () => {
    const { sb } = await setup();
    await install(sb);
    const one = { BUN_OPTIONS: "--smol", NODE_PATH: "/not/there/node-path" };
    const r = await starter(sb, ["run", "entries/userenv.ts"], { env: { ...UNSET, ...one } });
    expectExit(r, 0);
    const seen = JSON.parse(r.out);
    expect(seen.saved, r.err).toBe("1");
    expect(seen.orig, r.err).toEqual(copies(one));
  });

  test("nothing set at all: only the marker", async () => {
    const { sb } = await setup();
    await install(sb);
    const r = await starter(sb, ["run", "entries/userenv.ts"], { env: UNSET });
    expectExit(r, 0);
    const seen = JSON.parse(r.out);
    expect(seen.saved, r.err).toBe("1");
    expect(seen.orig, r.err).toEqual(none());
  });

  // sh keeps an empty value; PowerShell does not on Windows (before pwsh 7.5 an empty variable
  // is an unset one), so there the copy may be missing, never something else.
  test("an empty variable comes back empty (sh) or not at all (Windows)", async () => {
    const { sb } = await setup();
    await install(sb);
    const r = await starter(sb, ["run", "entries/userenv.ts"], { env: { ...UNSET, NODE_PATH: "" } });
    expectExit(r, 0);
    const seen = JSON.parse(r.out);
    if (IS_WIN) expect([null, ""], r.err).toContain(seen.orig.NODE_PATH);
    else expect(seen.orig.NODE_PATH, r.err).toBe("");
    expect(seen.live.NODE_PATH, r.err).toBeNull();
  });

  test("only the outermost starter saves: with the marker set, the copies stay as they are", async () => {
    const { sb } = await setup();
    await install(sb);
    // what a nested starter sees: the cleaned variables, the transpiler cache "0", the outer copies
    const r = await starter(sb, ["run", "entries/userenv.ts"], {
      env: {
        ...UNSET,
        GETTY_BUN_ENV_SAVED: "1",
        GETTY_BUN_ORIG_BUN_OPTIONS: "--smol",
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        BUN_OPTIONS: "--inner-value-not-saved",
      },
    });
    expectExit(r, 0);
    const seen = JSON.parse(r.out);
    expect(seen.saved, r.err).toBe("1");
    expect(seen.orig, r.err).toEqual(copies({ BUN_OPTIONS: "--smol" }));
    expect(seen.live, r.err).toEqual({ ...none(), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
  });
});
