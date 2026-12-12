// k106 (ADR 0017): the user launcher `getty-bun` on PATH, installed by the generated installer into a
// temporary GETTY_HOME and then run as a user runs it. One scenario, one test, every route the leg has:
//
//   POSIX legs     the sh launcher <GETTY_HOME>/bin/getty-bun
//   Windows legs   cmd.exe running the bare name (PATHEXT finds getty-bun.cmd); the leg's PowerShell
//                  (powershell or pwsh) running the bare name under -ExecutionPolicy Restricted; Git
//                  Bash running the extensionless sh launcher, which forwards to PowerShell
//
// Scenarios: 2 the words, 3 file runs, 4 files that are not readable, 5 isolation, 6 shared slot and lock,
// 7 Windows only (which file a bare name resolves to, the Git Bash forms). Scenario 1, the installers'
// PATH cases, is install.test.ts. Bun comes from the fixture mirror only (GETTY_BUN_MIRROR); HOME,
// USERPROFILE and GETTY_HOME are temporary directories; no process is killed by name.
//
// A test that cannot run on a leg is registered as a skip with the reason in its name.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/launcher.test.ts

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  IS_WIN,
  REAL_VERSION,
  STARTER,
  UMLAUTS,
  cleanupAll,
  exists,
  expectExit,
  failureLine,
  findGitBashExe,
  install,
  lines,
  pollUntil,
  realRoutes,
  run,
  samePath,
  sandbox,
  slotBun,
  snapshot,
  startServer,
  starter,
  status,
  track,
  type FixtureServer,
  type RunResult,
  type Sandbox,
} from "./lib/harness";
import { testWhen } from "./lib/when";
import { DASH_ARGS, EXTRA_ARGS, POSIX_ONLY_ARGS } from "./lib/args";
import {
  PS_FLAGS,
  RELEASE,
  USAGE,
  binDir,
  deleteKeyRoot,
  installLauncher,
  launcherEnv,
  launcherPath,
  RENDER_LAUNCHER,
  newKeyRoot,
} from "./lib/launcher";

setDefaultTimeout(300_000);
afterAll(cleanupAll); // this file removes its own sandboxes and servers
const KEY_ROOT = newKeyRoot("launcher");
afterAll(async () => {
  const code = await deleteKeyRoot(KEY_ROOT); // install.ps1's test keys; reg.exe exits 1 when none was created
  if (code !== null && code !== 0 && code !== 1) console.warn(`[bootstrap-test] reg delete of ${KEY_ROOT} exited ${code}`);
});
let keyCounter = 0;
const nextKey = () => `${KEY_ROOT}\\k${++keyCounter}\\Environment`;

const q = (s: string) => JSON.stringify(s);
const psq = (w: string) => `'${w.replaceAll("'", "''")}'`;
/** The two arguments PowerShell's native-command passing alters (CI run 46031834399; polyglot.test.ts). */
const PS_NATIVE_LIMIT = ["--%", "-Command x"];

// ---------------------------------------------------------------------------------------
// routes

interface CallOptions {
  cwd?: string;
  stdin?: Uint8Array | string;
  env?: Record<string, string>;
  timeoutMs?: number;
}
interface Route {
  name: string;
  /** null when it can run here, else why not (the test is then a skip named with the reason) */
  missing: string | null;
  /** `getty-bun <args>` as this route's shell runs it, in the sandbox's launcher environment */
  call(sb: Sandbox, args: string[], o?: CallOptions): Promise<RunResult>;
  /** an absolute path as this route's shell takes it */
  abs(p: string): string;
  /** blank, dash and non-ASCII arguments this route passes untouched */
  args: string[];
}

function exec(sb: Sandbox, argv: string[], o: CallOptions): Promise<RunResult> {
  return run(argv, { env: launcherEnv(sb, o.env), cwd: o.cwd ?? sb.cwd, stdin: o.stdin, timeoutMs: o.timeoutMs ?? 180_000 });
}

const SH_ARGS = ["a b", "über", "$HOME", "*", ...DASH_ARGS, ...POSIX_ONLY_ARGS];
const WIN_ARGS = ["a b", "über", ...DASH_ARGS.filter((a) => !PS_NATIVE_LIMIT.includes(a))];

const shRoute: Route = {
  name: "sh launcher",
  missing: null,
  abs: (p) => p,
  args: SH_ARGS,
  call: (sb, args, o = {}) => exec(sb, [launcherPath(sb), ...args], o),
};

const comspec = process.env.ComSpec ?? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe");
const cmdRoute: Route = {
  name: "cmd.exe",
  missing: null,
  abs: (p) => p,
  args: WIN_ARGS,
  call: (sb, args, o = {}) => exec(sb, [comspec, "/d", "/c", "getty-bun", ...args], o),
};

// PowerShell's -Command turns every non-zero native exit into 1; the tail restores the entry's code
const psRoute: Route = {
  name: `${STARTER}, bare name, ExecutionPolicy Restricted`,
  missing: null,
  abs: (p) => p,
  args: WIN_ARGS,
  call: (sb, args, o = {}) =>
    exec(sb, [STARTER, ...PS_FLAGS, "-ExecutionPolicy", "Restricted", "-Command", `getty-bun ${args.map(psq).join(" ")}; exit $LASTEXITCODE`], o),
};

const gitBash = IS_WIN ? findGitBashExe() : null;
/** C:\a\b -> /c/a/b, the path as Git Bash writes it */
const gitPosix = (p: string) => p.replace(/^([A-Za-z]):[\\/]/, (_, d: string) => `/${d.toLowerCase()}/`).replaceAll("\\", "/");
const gitBashRoute: Route = {
  name: "Git Bash",
  missing: gitBash === null ? "Git Bash bash.exe not found (looked via `git --exec-path` and the standard install paths)" : null,
  abs: gitPosix,
  args: ["a b", "über", ...DASH_ARGS],
  call: (sb, args, o = {}) => exec(sb, [gitBash!, "-c", 'getty-bun "$@"', "_", ...args], o),
};

const routes: Route[] = IS_WIN ? [cmdRoute, psRoute, gitBashRoute] : [shRoute];
const primary = routes[0]!;

function row(route: Route, name: string, fn: () => Promise<void>, timeoutMs?: number): void {
  testWhen(route.missing === null, route.missing ?? "", `[${route.name}] ${name}`, fn, timeoutMs);
}

// ---------------------------------------------------------------------------------------
// fixtures

interface Ctx {
  sb: Sandbox;
  server: FixtureServer;
  /** a directory of the test's own entries */
  work: string;
}

const ARGV_ENTRY = `// what the launcher gave this entry
process.stdout.write(JSON.stringify({ argv1: process.argv[1], cwd: process.cwd(), args: process.argv.slice(2) }) + "\\n");
`;

/** A sandbox with the launcher installed by the generated installer and a fixture mirror; no Bun yet. */
async function launcherCtx(o: { delayMs?: number; homeName?: string } = {}): Promise<Ctx> {
  const server = startServer(await realRoutes(), o.delayMs ? { delayMs: o.delayMs } : {});
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url, ...(o.homeName ? { homeName: o.homeName } : {}) });
  await installLauncher(sb, nextKey());
  const work = join(sb.tmp, "work");
  for (const f of ["x.js", "sub/y.js", "dir with space/s p.js", "argv.js"]) {
    await mkdir(join(work, f, ".."), { recursive: true });
    await writeFile(join(work, f), ARGV_ENTRY);
  }
  return { sb, server, work };
}

/** The same with Bun installed by the plain starter, shared by every row that only runs entries. */
let readyCtx: Promise<Ctx> | null = null;
function ready(): Promise<Ctx> {
  return (readyCtx ??= (async () => {
    const c = await launcherCtx();
    await install(c.sb);
    return c;
  })());
}

/** stdout of an entry that printed one JSON line */
const json = (r: RunResult) => JSON.parse(r.out.trim());

/** What a launcher call must not leave behind: anything of Bun's install. */
async function expectNothingInstalled(c: Ctx, before: string[]) {
  expect(await exists(join(c.sb.home, "runtimes")), "runtimes/ exists: a slot, lock or staging was created").toBe(false);
  expect(await snapshot(c.sb.home), "GETTY_HOME changed").toEqual(before);
  expect(c.server.total(), "the launcher asked the mirror").toBe(0);
}

// ---------------------------------------------------------------------------------------
// 2: the words

describe(`launcher words [${STARTER}]`, () => {
  for (const route of routes) {
    row(route, "--version is `getty-bun <package.json version> bun <pin>` on stdout, exit 0, nothing installed", async () => {
      const c = await launcherCtx();
      const before = await snapshot(c.sb.home);
      const r = await route.call(c.sb, ["--version"]);
      expectExit(r, 0);
      expect(r.err).toBe("");
      expect(lines(r.out)).toEqual([`getty-bun ${RELEASE} bun ${REAL_VERSION}`]);
      await expectNothingInstalled(c, before);
    });

    row(route, "--help is the usage on stdout, exit 0, nothing on stderr, nothing installed", async () => {
      const c = await launcherCtx();
      const before = await snapshot(c.sb.home);
      const r = await route.call(c.sb, ["--help"]);
      expectExit(r, 0);
      expect(r.err).toBe("");
      expect(lines(r.out)).toEqual([USAGE]);
      await expectNothingInstalled(c, before);
    });

    row(route, "no argument, an unknown word, run, run-ready, run-mcp and extra arguments after a word are the usage line, exit 1, nothing installed", async () => {
      const c = await launcherCtx();
      const before = await snapshot(c.sb.home);
      const cases: string[][] = [
        [],
        ["foo"],
        ["run"],
        ["run", "x.js"],
        ["run-ready", "x.js"],
        ["run-mcp", "x.js"],
        ["status", "extra"],
        ["ensure", "extra"],
        ["--version", "extra"],
        ["--help", "extra"],
      ];
      for (const args of cases) {
        const r = await route.call(c.sb, args);
        const why = `getty-bun ${args.join(" ")}: exit ${r.code}, stdout ${q(r.out)}, stderr ${q(r.err)}`;
        expect(r.code, why).toBe(1);
        expect(failureLine(r), why).toBe(`getty-bun: ${USAGE}`);
        expect(r.out, why).toBe("");
      }
      await expectNothingInstalled(c, before);
    });

    row(route, "status and ensure equal the starter's for the same GETTY_HOME, before and after the install", async () => {
      const c = await launcherCtx();
      const sameAsStarter = async (word: string) => {
        const l = await route.call(c.sb, [word]);
        const s = await starter(c.sb, [word]);
        expect(l.code, `launcher ${word}: ${l.err}`).toBe(s.code);
        expect(l.err, `${word} stderr`).toBe(s.err);
        return { l, s };
      };
      const missing = await sameAsStarter("status");
      expect(JSON.parse(missing.l.out)).toEqual(JSON.parse(missing.s.out));
      expect(JSON.parse(missing.l.out).state).toBe("missing");

      const first = await route.call(c.sb, ["ensure"]); // installs, from the fixture mirror
      expectExit(first, 0);
      expect(c.server.archives(), "the launcher's ensure downloaded once").toBe(1);
      const ensureAgain = await sameAsStarter("ensure"); // both on a ready slot now
      expect(ensureAgain.l.out).toBe(ensureAgain.s.out);
      const readyStatus = await sameAsStarter("status");
      expect(JSON.parse(readyStatus.l.out)).toEqual(JSON.parse(readyStatus.s.out));
      expect(JSON.parse(readyStatus.l.out).state).toBe("ready");
      expect(c.server.archives(), "a second install").toBe(1);
    });
  }
});

// ---------------------------------------------------------------------------------------
// 3: file runs

describe(`launcher file runs [${STARTER}]`, () => {
  for (const route of routes) {
    const forms = (c: Ctx) => {
      const w = c.work;
      const ex = join(w, "x.js");
      const space = join(w, "dir with space", "s p.js");
      return [
        { name: "a bare name: x.js", cwd: w, arg: "x.js", file: ex },
        { name: "./x.js", cwd: w, arg: "./x.js", file: ex },
        { name: "sub/y.js", cwd: w, arg: "sub/y.js", file: join(w, "sub", "y.js") },
        { name: "../x.js from a sub directory", cwd: join(w, "sub"), arg: "../x.js", file: ex },
        { name: "an absolute path from another cwd", cwd: c.sb.cwd, arg: route.abs(ex), file: ex },
        { name: "a relative path with spaces", cwd: w, arg: "dir with space/s p.js", file: space },
        { name: "an absolute path with spaces", cwd: c.sb.cwd, arg: route.abs(space), file: space },
      ];
    };
    // the forms are computed from a context, but the rows are registered now: names only here
    for (const [i, name] of [
      "a bare name: x.js",
      "./x.js",
      "sub/y.js",
      "../x.js from a sub directory",
      "an absolute path from another cwd",
      "a relative path with spaces",
      "an absolute path with spaces",
    ].entries()) {
      row(route, `${name}: the entry sees an absolute process.argv[1] and the caller's cwd`, async () => {
        const c = await ready();
        const f = forms(c)[i]!;
        const r = await route.call(c.sb, [f.arg], { cwd: f.cwd });
        expectExit(r, 0);
        expect(r.err).toBe("");
        const seen = json(r);
        expect(isAbsolute(seen.argv1), `process.argv[1] is ${q(seen.argv1)}`).toBe(true);
        expect(samePath(seen.argv1, f.file), `process.argv[1] ${q(seen.argv1)}, wanted ${q(f.file)}`).toBe(true);
        expect(samePath(seen.cwd, f.cwd), `cwd ${q(seen.cwd)}, wanted ${q(f.cwd)}`).toBe(true);
        expect(seen.args).toEqual([]);
      });
    }

    row(route, "the arguments reach the entry untouched (blanks, dashes, --name=value, non-ASCII)", async () => {
      const c = await ready();
      const r = await route.call(c.sb, [route.abs(join(c.work, "argv.js")), ...route.args], { cwd: c.work });
      expectExit(r, 0);
      expect(json(r).args).toEqual(route.args);
    });

    row(route, "a file name is no Bun flag: the entry's arguments follow it and the path is passed as given", async () => {
      const c = await ready();
      await mkdir(join(c.work, "-dash"), { recursive: true });
      await writeFile(join(c.work, "-dash", "a.js"), ARGV_ENTRY);
      const r = await route.call(c.sb, ["-dash/a.js", "--version", "--help"], { cwd: c.work });
      expectExit(r, 0);
      const seen = json(r);
      expect(samePath(seen.argv1, join(c.work, "-dash", "a.js"))).toBe(true);
      expect(seen.args).toEqual(["--version", "--help"]);
    });

    row(route, "stdin reaches the entry and stdout is byte for byte, for the exit codes 0, 1, 2, 7 and 255", async () => {
      const c = await ready();
      const echo = route.abs(join(c.sb.root, "entries", "echo.ts"));
      const input = new Uint8Array([...Buffer.from("zeile eins üä 日本\n"), 0, 1, 2, 254, 255, 10, 13, 10]);
      for (const code of [0, 1, 2, 7, 255]) {
        const r = await route.call(c.sb, [echo, String(code)], { stdin: input });
        const why = `exit ${r.code} (wanted ${code}), stdout ${q(r.out)}, stderr ${q(r.err)}`;
        expect(r.code, why).toBe(code);
        expect(Buffer.from(r.stdout).equals(Buffer.from(input)), `stdout is not the stdin: ${why}`).toBe(true);
        expect(r.err, `the entry's code ${code} came with a stderr line: a launcher failure?`).toBe("");
      }
    });

    row(route, "an entry's text output (UTF-8) is untouched", async () => {
      const c = await ready();
      const r = await route.call(c.sb, [route.abs(join(c.sb.root, "entries", "emit.ts"))]);
      expectExit(r, 0);
      expect(Buffer.from(r.stdout).equals(Buffer.from(UMLAUTS))).toBe(true);
    });
  }

  // POSIX only: PowerShell 5.1 drops an empty argument before a .cmd, and cmd.exe and -Command mangle quotes
  // and trailing backslashes before the launcher sees them (README, "Windows launcher", limits)
  testWhen(
    !IS_WIN,
    "Windows PowerShell 5.1 drops an empty argument before the .cmd, and the quote and backslash forms are not asserted through cmd.exe (README, Windows launcher)",
    "[sh launcher] empty, trailing-colon, embedded-quote and trailing-backslash arguments reach the entry untouched",
    async () => {
      const c = await ready();
      const r = await shRoute.call(c.sb, [join(c.work, "argv.js"), ...EXTRA_ARGS, "", "x"], { cwd: c.work });
      expectExit(r, 0);
      expect(json(r).args).toEqual([...EXTRA_ARGS, "", "x"]);
    },
  );
});

// ---------------------------------------------------------------------------------------
// 4: a file that is not a readable regular file

describe(`launcher files that cannot be read [${STARTER}]`, () => {
  for (const route of routes) {
    row(route, "a missing file and a directory: `getty-bun: <file> is not a readable regular file`, exit 1, no slot, lock or staging", async () => {
      const c = await launcherCtx();
      await mkdir(join(c.work, "adir"), { recursive: true });
      await mkdir(join(c.work, "adir.js"), { recursive: true });
      const before = await snapshot(c.sb.home);
      for (const arg of ["missing.js", "sub/missing.ts", "adir/", "adir.js", "adir"]) {
        // `adir` has no slash and no .js: a word, so the usage; the others are files
        const r = await route.call(c.sb, [arg], { cwd: c.work });
        const word = arg === "adir";
        expect(r.code, `${arg}: stderr ${q(r.err)}`).toBe(1);
        expect(failureLine(r), arg).toBe(word ? `getty-bun: ${USAGE}` : `getty-bun: ${arg} is not a readable regular file`);
        expect(r.out, arg).toBe("");
      }
      await expectNothingInstalled(c, before);
    });

    row(route, "a missing file after an install does not start Bun", async () => {
      const c = await ready();
      const requests = c.server.total();
      const r = await route.call(c.sb, ["no-such-file.js"], { cwd: c.work, stdin: "never read\n" });
      expect(r.code).toBe(1);
      expect(failureLine(r)).toBe("getty-bun: no-such-file.js is not a readable regular file");
      expect(c.server.total()).toBe(requests);
    });
  }

  const asRoot = !IS_WIN && process.getuid?.() === 0;
  testWhen(
    !IS_WIN && !asRoot,
    IS_WIN ? "Windows: a file cannot be made unreadable here without a fixture process holding it open" : "running as root: mode 000 is still readable",
    "[sh launcher] an unreadable file (mode 000): the same line, exit 1, no slot, lock or staging",
    async () => {
      const c = await launcherCtx();
      const f = join(c.work, "noread.js");
      await writeFile(f, ARGV_ENTRY);
      await chmod(f, 0o000);
      const before = await snapshot(c.sb.home);
      const r = await shRoute.call(c.sb, ["noread.js"], { cwd: c.work });
      expect(r.code, `stderr ${q(r.err)}`).toBe(1);
      expect(failureLine(r)).toBe("getty-bun: noread.js is not a readable regular file");
      await expectNothingInstalled(c, before);
    },
  );
});

// ---------------------------------------------------------------------------------------
// 5: isolation, as hostile-cwd.test.ts for the starters

const LOADER_VARS = [
  "BUN_OPTIONS",
  "BUN_INSPECT_PRELOAD",
  "BUN_INSPECT",
  "BUN_INSPECT_CONNECT_TO",
  "NODE_PATH",
  "NODE_COMPILE_CACHE",
  "BUN_INTERNAL_WEBVIEW_HOST",
  "BUN_RUNTIME_TRANSPILER_CACHE_PATH",
  "GETTY_BUN_ENV_SAVED",
  "GETTY_BUN_ORIG_BUN_OPTIONS",
  "GETTY_BUN_ORIG_BUN_INSPECT_PRELOAD",
  "GETTY_BUN_ORIG_NODE_PATH",
] as const;
const HOSTILE_ENTRY = `let pkg: unknown = null;
try { pkg = require("k106-nodepath-pkg"); } catch {}
const names = ${JSON.stringify(LOADER_VARS)};
process.stdout.write(JSON.stringify({
  cwd: process.cwd(),
  pkg,
  dotenv: process.env.K106_DOTENV ?? null,
  preloaded: (globalThis as any).__k106 ?? null,
  env: Object.fromEntries(names.map((n) => [n, process.env[n] ?? null])),
}) + "\\n");
`;

interface Attack {
  project: string;
  env: Record<string, string>;
  entry: string;
  markers: string[];
}
let attacks = 0;

/** A project with a bunfig.toml preload and a .env, a BUN_OPTIONS and a BUN_INSPECT_PRELOAD preload, a NODE_PATH package. */
async function hostile(c: Ctx): Promise<Attack> {
  const dir = join(c.sb.tmp, `hostile-${++attacks}`);
  const project = join(dir, "project");
  const markers = join(dir, "markers");
  await mkdir(project, { recursive: true });
  await mkdir(markers, { recursive: true });
  const fwd = (p: string) => p.replaceAll("\\", "/");
  const marker = (n: string) => join(markers, n);
  const script = async (n: string, body: string) => {
    const p = join(markers, `${n}.ts`);
    await writeFile(p, `import { writeFileSync } from "node:fs";\nwriteFileSync(${q(marker(n))}, "ran");\n${body}\n`);
    return p;
  };
  await writeFile(
    join(project, "pre.ts"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${q(marker("project-preload"))}, "ran");\n(globalThis as any).__k106 = "project";\n`,
  );
  await writeFile(join(project, "bunfig.toml"), `preload = ["./pre.ts"]\n`);
  await writeFile(join(project, ".env"), "K106_DOTENV=from-dotenv\n");
  const optionsPreload = await script("bun-options-preload", "");
  const inspectPreload = await script("bun-inspect-preload", "");
  const nodePath = join(dir, "node_path");
  await mkdir(join(nodePath, "k106-nodepath-pkg"), { recursive: true });
  await writeFile(join(nodePath, "k106-nodepath-pkg", "index.js"), `module.exports = "from-node-path";\n`);
  const entry = join(c.work, "hostile.ts");
  await writeFile(entry, HOSTILE_ENTRY);
  const env: Record<string, string> = {
    BUN_OPTIONS: `--preload=${fwd(optionsPreload)}`,
    BUN_INSPECT_PRELOAD: fwd(inspectPreload),
    NODE_PATH: nodePath,
  };
  return {
    project,
    env,
    entry,
    markers: ["project-preload", "bun-options-preload", "bun-inspect-preload"].map(marker),
  };
}

describe(`launcher isolation (k29, ADR 0014) [${STARTER}]`, () => {
  for (const route of routes) {
    testWhen(
      route.name !== "Git Bash",
      "not run through Git Bash: its code is the PowerShell launcher's, which the other routes run; MSYS rewrites path-like environment values on the way into Git Bash (not checked)",
      `[${route.name}] the project's bunfig.toml preload and .env, BUN_OPTIONS, BUN_INSPECT_PRELOAD and NODE_PATH do not reach the entry; the user's values are kept as GETTY_BUN_ORIG_*; cwd stays the project`,
      async () => {
        if (route.missing !== null) throw new Error(route.missing);
        const c = await ready();
        const a = await hostile(c);
        const { slot } = await status(c.sb);
        // the control: a raw Bun in the project cwd shows every attack working here
        const control = await run([slotBun(slot), "--no-install", a.entry], { env: { ...c.sb.env, ...a.env }, cwd: a.project, timeoutMs: 60_000 });
        const why = `control exit ${control.code}, stderr ${q(control.err)}, stdout ${q(control.out)}`;
        expect(control.code, why).toBe(0);
        const raw = json(control);
        expect(raw.dotenv, `.env not loaded: ${why}`).toBe("from-dotenv");
        expect(raw.preloaded, `bunfig preload did not run: ${why}`).toBe("project");
        expect(raw.pkg, `NODE_PATH had no effect: ${why}`).toBe("from-node-path");
        for (const m of a.markers) expect(await exists(m), `control left no marker ${m}: ${why}`).toBe(true);
        for (const m of a.markers) await rm(m, { force: true });

        const r = await route.call(c.sb, [route.abs(a.entry)], { cwd: a.project, env: a.env });
        const rwhy = `exit ${r.code}, stderr ${q(r.err)}, stdout ${q(r.out)}`;
        expectExit(r, 0);
        for (const m of a.markers) expect(await exists(m), `${m} exists: ${rwhy}`).toBe(false);
        const seen = json(r);
        expect(samePath(seen.cwd, a.project), `entry cwd ${seen.cwd}: ${rwhy}`).toBe(true);
        expect(seen.dotenv, rwhy).toBeNull();
        expect(seen.preloaded, rwhy).toBeNull();
        expect(seen.pkg, rwhy).toBeNull();
        expect(seen.env, rwhy).toEqual({
          BUN_OPTIONS: null,
          BUN_INSPECT_PRELOAD: null,
          BUN_INSPECT: null,
          BUN_INSPECT_CONNECT_TO: null,
          NODE_PATH: null,
          NODE_COMPILE_CACHE: null,
          BUN_INTERNAL_WEBVIEW_HOST: null,
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
          GETTY_BUN_ENV_SAVED: "1",
          GETTY_BUN_ORIG_BUN_OPTIONS: a.env.BUN_OPTIONS!,
          GETTY_BUN_ORIG_BUN_INSPECT_PRELOAD: a.env.BUN_INSPECT_PRELOAD!,
          GETTY_BUN_ORIG_NODE_PATH: a.env.NODE_PATH!,
        });
      },
    );
  }
});

// ---------------------------------------------------------------------------------------
// 6: one slot, one lock with the plain starter

describe(`launcher shares the slot and the lock with the starter [${STARTER}]`, () => {
  for (const route of routes) {
    row(route, "a slot installed by the plain starter is used by the launcher: no request to the mirror", async () => {
      const c = await launcherCtx();
      await install(c.sb);
      expect(c.server.archives()).toBe(1);
      const requests = c.server.total();
      const r = await route.call(c.sb, [route.abs(join(c.sb.root, "entries", "echo.ts")), "3"], { stdin: "shared\n" });
      expectExit(r, 3);
      expect(r.out).toBe("shared\n");
      expect(c.server.total(), "the launcher went to the mirror").toBe(requests);
    });

    row(route, "a slot installed by the launcher is used by the plain starter: one download, the same slot", async () => {
      const c = await launcherCtx();
      const e = await route.call(c.sb, ["ensure"]);
      expectExit(e, 0);
      expect(c.server.archives()).toBe(1);
      const requests = c.server.total();
      const s = await starter(c.sb, ["run", "entries/info.ts"]);
      expectExit(s, 0);
      expect(JSON.parse(s.out).version).toBe(REAL_VERSION);
      const l = JSON.parse((await route.call(c.sb, ["status"])).out);
      expect(l.state).toBe("ready");
      expect((await status(c.sb)).slot).toBe(l.slot);
      expect(c.server.total(), "the starter went to the mirror").toBe(requests);
    });

    row(route, "two concurrent launcher runs on an empty GETTY_HOME install once", async () => {
      const c = await launcherCtx({ delayMs: 1500 });
      const echo = route.abs(join(c.sb.root, "entries", "echo.ts"));
      const [a, b] = await Promise.all([
        route.call(c.sb, [echo, "0"], { stdin: "one\n" }),
        route.call(c.sb, [echo, "0"], { stdin: "two\n" }),
      ]);
      expectExit(a, 0);
      expectExit(b, 0);
      expect(a.out).toBe("one\n");
      expect(b.out).toBe("two\n");
      expect(c.server.archives(), "both installed: the lock is not shared").toBe(1);
    });

    row(route, "a launcher run and a starter run at once on an empty GETTY_HOME install once", async () => {
      const c = await launcherCtx({ delayMs: 1500 });
      const [a, b] = await Promise.all([
        route.call(c.sb, [route.abs(join(c.sb.root, "entries", "echo.ts")), "0"], { stdin: "launcher\n" }),
        starter(c.sb, ["run", "entries/echo.ts", "0"], { stdin: "starter\n" }),
      ]);
      expectExit(a, 0);
      expectExit(b, 0);
      expect(a.out).toBe("launcher\n");
      expect(b.out).toBe("starter\n");
      expect(c.server.archives(), "both installed: the lock is not shared").toBe(1);
    });
  }
});

// ---------------------------------------------------------------------------------------
// 7: Windows only

const winOnly = (name: string, fn: () => Promise<void>) =>
  testWhen(IS_WIN, "Windows only", name, fn);

describe(`launcher on Windows [${STARTER}]`, () => {
  for (const kind of ["powershell", "pwsh"] as const) {
    const bin = IS_WIN ? Bun.which(kind) : null;
    testWhen(
      IS_WIN && bin !== null,
      IS_WIN ? `${kind} is not installed on this machine` : "Windows only",
      `[${kind}] Get-Command getty-bun resolves to getty-bun.cmd although getty-bun and getty-bun-launcher.ps1 are in the same directory; a bare getty-bun --version works under -ExecutionPolicy Restricted`,
      async () => {
        const c = await launcherCtx();
        expect(await Bun.file(join(binDir(c.sb), "getty-bun")).exists()).toBe(true);
        expect(await Bun.file(join(binDir(c.sb), "getty-bun-launcher.ps1")).exists()).toBe(true);
        const env = launcherEnv(c.sb);
        const flags = [...PS_FLAGS, "-ExecutionPolicy", "Restricted"];
        const which = await run([bin!, ...flags, "-Command", "(Get-Command getty-bun).Source"], { env, cwd: c.sb.cwd, timeoutMs: 60_000 });
        expectExit(which, 0);
        expect(samePath(which.out.trim(), join(binDir(c.sb), "getty-bun.cmd")), `Get-Command getty-bun gave ${q(which.out)}`).toBe(true);
        const v = await run([bin!, ...flags, "-Command", "getty-bun --version; exit $LASTEXITCODE"], { env, cwd: c.sb.cwd, timeoutMs: 120_000 });
        expectExit(v, 0);
        expect(lines(v.out)).toEqual([`getty-bun ${RELEASE} bun ${REAL_VERSION}`]);
      },
    );
  }

  winOnly("[Git Bash] getty-bun with an absolute /c/... path and with a relative path runs the file; the entry sees the caller's cwd", async () => {
    if (gitBashRoute.missing !== null) throw new Error(`${gitBashRoute.missing}: a Windows leg with no Git Bash cannot run this (not a pass)`);
    const c = await ready();
    const file = join(c.work, "x.js");
    const abs = await gitBashRoute.call(c.sb, [gitPosix(file)], { cwd: c.sb.cwd });
    expectExit(abs, 0);
    expect(samePath(json(abs).argv1, file), abs.out).toBe(true);
    expect(samePath(json(abs).cwd, c.sb.cwd), abs.out).toBe(true);
    const rel = await gitBashRoute.call(c.sb, ["x.js"], { cwd: c.work });
    expectExit(rel, 0);
    expect(samePath(json(rel).argv1, file), rel.out).toBe(true);
    expect(samePath(json(rel).cwd, c.work), rel.out).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------
// 8: the lines cmd.exe runs are the same in every release (any OS)

const { cmdLauncher } = (await import(RENDER_LAUNCHER)) as typeof import("../render-launcher");

describe(`getty-bun.cmd constant body [${STARTER}]`, () => {
  test("two renders with other releases and pins are byte-identical up to the first rem line, and neither release nor pin is in that part", () => {
    const releases: Array<[string, string]> = [["0.0.1", "1.4.5"], ["10.20.300-rc.1", "1.10.0"]];
    const renders = releases.map(([rel, pin]) => cmdLauncher(rel, pin));
    const heads = renders.map((text) => {
      const m = /\r?\nrem /.exec(text);
      expect(m, "no `rem ` line in the render").not.toBeNull();
      return text.slice(0, m!.index);
    });
    expect(heads[0]!.length, "the part before the first rem line is empty").toBeGreaterThan(100);
    expect(heads[0]!).toContain("exit /b");
    expect(heads[1], "the lines cmd.exe runs differ between two releases").toBe(heads[0]!);
    for (const [i, [rel, pin]] of releases.entries()) {
      expect(heads[i]!.includes(rel), `release ${rel} before the first rem line`).toBe(false);
      expect(heads[i]!.includes(pin), `pin ${pin} before the first rem line`).toBe(false);
      expect(renders[i]!.includes(rel) && renders[i]!.includes(pin), "the render does not carry its release and pin at all").toBe(true);
    }
    expect(renders[0], "the parameters change nothing").not.toBe(renders[1]);
  });

  test("extensions are enabled on the second line, right after @echo off: before any call, exit /b or %~dp0 (k116)", () => {
    const text = cmdLauncher("0.0.1", "1.4.5");
    const head = text.slice(0, /\r?\nrem /.exec(text)!.index);
    expect(head.split(/\r?\n/).slice(0, 2)).toEqual(["@echo off", "setlocal EnableExtensions DisableDelayedExpansion"]);
  });
});

// ---------------------------------------------------------------------------------------
// the .cmd on Windows: cmd.exe edge cases (rows run on the powershell and the pwsh leg alike; cmd.exe is
// the same, the leg's PowerShell runs install.ps1). Nothing here is run on this host: first run is CI.

/** a path that cmd.exe's special characters and non-ASCII letters all occur in (` &()%x%!^`, ü, ö) */
const UNUSUAL_HOME = "h &()%x%!^ü ö";

let wrapperCounter = 0;
/**
 * A batch file whose one line is run by cmd.exe as written: the quoted-name forms need a command line
 * Bun.spawn would escape (`\"`), which cmd.exe /c does not understand. The batch file starts a second
 * cmd.exe with that line verbatim, as `cmd /d /c "\"getty-bun\" --version"` does from a shell.
 */
async function quotedCall(c: Ctx, line: string, cwd: string): Promise<RunResult> {
  return batCall(c, `"%ComSpec%" /d /s /c "${line}"`, cwd);
}

/** A batch file of the given lines, run by cmd.exe: what must happen inside cmd (a variable cleared, a quoted line) is written here. */
async function batCall(c: Ctx, body: string, cwd: string, env: Record<string, string> = launcherEnv(c.sb)): Promise<RunResult> {
  const bat = join(c.sb.tmp, `quoted-${++wrapperCounter}.bat`);
  await writeFile(bat, `@echo off\r\n${body}\r\n`);
  return run([comspec, "/d", "/c", bat], { env, cwd, timeoutMs: 120_000 });
}

describe(`getty-bun.cmd on Windows [${STARTER}]`, () => {
  const cmd = winOnly;

  for (const quoted of ['"getty-bun"', '"getty-bun.cmd"']) {
    cmd(`a decoy getty-bun-launcher.ps1 in the working directory never runs when the .cmd is called as ${quoted}`, async () => {
      const c = await launcherCtx();
      const decoyDir = join(c.sb.tmp, "decoy dir");
      const marker = join(c.sb.tmp, "decoy-ran.txt");
      await mkdir(decoyDir, { recursive: true });
      await writeFile(join(decoyDir, "getty-bun-launcher.ps1"), `Set-Content -Path ${psq(marker)} -Value ran\r\nexit 3\r\n`);
      const r = await quotedCall(c, `${quoted} --version`, decoyDir);
      expect(await exists(marker), `the decoy ran (exit ${r.code}, stdout ${q(r.out)}, stderr ${q(r.err)})`).toBe(false);
      // The label form `%~dp0` of a quoted name may or may not give the .cmd its own directory (README, launcher): both
      // outcomes keep the decoy from running, and the branch taken is logged so the CI run records which one it was.
      console.warn(`[bootstrap-test] NOTE decoy row ${quoted}: ${r.code === 0 ? "the .cmd found its own directory (exit 0)" : "the .cmd refused with its own-directory line (exit 1)"}`);
      if (r.code === 0) {
        expect(lines(r.out)).toEqual([`getty-bun ${RELEASE} bun ${REAL_VERSION}`]);
      } else {
        expectExit(r, 1);
        expect(failureLine(r)).toContain("getty-bun.cmd cannot tell its own directory");
        expect(r.out).toBe("");
      }
    });
  }

  cmd("SystemRoot unset: exit 1 and one `getty-bun: SystemRoot is not set` line", async () => {
    const c = await launcherCtx();
    // Not through the spawn env: libuv copies SYSTEMROOT back from the parent when the child's block lacks it. Cleared
    // inside the started cmd.exe instead, after the wrapper has its %ComSpec%.
    const r = await batCall(c, `set "SystemRoot="\r\ngetty-bun --version`, c.sb.cwd);
    expectExit(r, 1);
    expect(failureLine(r)).toMatch(/^getty-bun: SystemRoot is not set/);
    expect(r.out).toBe("");
  });

  cmd("getty-bun-launcher.ps1 missing beside the .cmd: exit 1 and the `is missing beside getty-bun.cmd` line", async () => {
    const c = await launcherCtx();
    await rm(join(binDir(c.sb), "getty-bun-launcher.ps1"));
    const r = await cmdRoute.call(c.sb, ["--version"]);
    expectExit(r, 1);
    expect(failureLine(r)).toMatch(/^getty-bun: getty-bun-launcher\.ps1 is missing beside getty-bun\.cmd/);
    expect(r.out).toBe("");
  });

  cmd("an ERRORLEVEL variable in the environment changes no exit code: entry 7 gives 7, entry 0 gives 0", async () => {
    const c = await ready();
    const echo = join(c.sb.root, "entries", "echo.ts");
    for (const want of [7, 0]) {
      const r = await cmdRoute.call(c.sb, [echo, String(want)], { env: { ERRORLEVEL: "5" } });
      expect(r.code, `entry ${want}: stderr ${q(r.err)}`).toBe(want);
    }
  });

  cmd("cmd /e:off (command extensions off): the .cmd still finds its directory and passes the entry's exit code: entry 7 gives 7, --version prints its line (k116)", async () => {
    const c = await ready();
    const echo = join(c.sb.root, "entries", "echo.ts");
    // A nested cmd.exe with extensions off runs the .cmd by its full name (a bare name needs PATHEXT, which /e:off may not apply);
    // the .cmd itself must switch extensions on before `call :label`, `exit /b` and `%~dp0`. Derived from cmd.exe's rules, first run is CI.
    const bin = binDir(c.sb);
    // The nested cmd's code is read by the wrapper batch itself, on its own line after the nested cmd returned (a line's %ERRORLEVEL%
    // expands when that line is parsed, so the same line would see the old value), and passed on by an explicit `exit /b`:
    // the wrapper's own end-of-file exit code is no link of the chain (a bare end can give 0 through cmd /c, k115).
    const nested = (inner: string) => `"%ComSpec%" /d /e:off /s /c "${inner}"\r\nexit /b %ERRORLEVEL%`;
    // Control: with extensions off, `if defined` is not an operator (`if /?`: DEFINED exists only with command extensions enabled);
    // cmd reads `defined` as a string to compare with `==` and fails on the syntax, so EXT_ON must not print. The same line
    // under /e:on must print it, which shows the line itself is sound and the difference is the /e:off.
    const probe = `if defined ComSpec (echo EXT_ON) else echo EXT_OFF`;
    const off = await batCall(c, `"%ComSpec%" /d /e:off /c "${probe}"`, c.sb.cwd);
    const on = await batCall(c, `"%ComSpec%" /d /e:on /c "${probe}"`, c.sb.cwd);
    expect(lines(on.out), `control /e:on: stderr ${q(on.err)}`).toEqual(["EXT_ON"]);
    expect(off.out, `control: command extensions are not off in the nested cmd /e:off (stderr ${q(off.err)})`).not.toContain("EXT_ON");
    const e = await batCall(c, nested(`"${join(bin, "getty-bun.cmd")}" "${echo}" 7`), c.sb.cwd);
    expect(e.code, `entry 7: stdout ${q(e.out)}, stderr ${q(e.err)}`).toBe(7);
    const v = await batCall(c, nested(`"${join(bin, "getty-bun.cmd")}" --version`), c.sb.cwd);
    expectExit(v, 0);
    expect(lines(v.out)).toEqual([`getty-bun ${RELEASE} bun ${REAL_VERSION}`]);
  });

  cmd("GETTY_BUN_CMD_DIR set by the caller does not reach the entry; the .cmd's own never does", async () => {
    const c = await ready();
    const entry = join(c.work, "cmddir.js");
    await writeFile(entry, `process.stdout.write(JSON.stringify({ dir: process.env.GETTY_BUN_CMD_DIR ?? null }) + "\\n");\n`);
    for (const env of [{ GETTY_BUN_CMD_DIR: "C:\\caller-set\\" }, {}]) {
      const r = await cmdRoute.call(c.sb, [entry], { env });
      expectExit(r, 0);
      expect(json(r).dir, `env ${q(JSON.stringify(env))}`).toBeNull();
    }
  });

  cmd("cmd /v:on: a `!` in an argument is delivered (the argument is bare: no ^ needed)", async () => {
    // cmd.exe applies no delayed expansion to a bare call of a batch file, so a!b reaches getty-bun.cmd as is (no ^ needed);
    // what the row proves is that the .cmd itself runs with DisableDelayedExpansion and passes the ! on (without it: ab).
    // Derived from cmd.exe's rules, not checked: if the CI run shows ab, the caller's escape is a^^!b.
    const c = await ready();
    const argv = join(c.work, "argv.js");
    const r = await run([comspec, "/v:on", "/d", "/c", "getty-bun", argv, "a!b"], { env: launcherEnv(c.sb), cwd: c.work, timeoutMs: 120_000 });
    expectExit(r, 0);
    expect(json(r).args).toEqual(["a!b"]);
  });

  cmd("a GETTY_HOME with a blank, &, ( ), %x%, !, ^ and non-ASCII letters: installed, and a file runs through the .cmd (argv and exit code)", async () => {
    const c = await launcherCtx({ homeName: UNUSUAL_HOME });
    expect(c.sb.home.endsWith(UNUSUAL_HOME)).toBe(true);
    await install(c.sb);
    const argv = join(c.work, "argv.js");
    const args = ["a b", "über", "(x)"];
    const r = await cmdRoute.call(c.sb, [argv, ...args], { cwd: c.work });
    expectExit(r, 0);
    expect(json(r).args).toEqual(args);
    // p&q: a direct spawn leaves & unquoted (libuv quotes only blanks and quotes) and cmd.exe would split the line, so it goes quoted;
    // called from the wrapper .bat itself, without a nested cmd: its quote toggling would leave p&q unquoted (argv: plain ASCII, no %)
    const amp = await batCall(c, `getty-bun "${argv}" "p&q"`, c.work);
    expectExit(amp, 0);
    expect(json(amp).args).toEqual(["p&q"]);
    const e = await cmdRoute.call(c.sb, [join(c.sb.root, "entries", "echo.ts"), "7"]);
    expect(e.code, `stderr ${q(e.err)}`).toBe(7);
    const v = await cmdRoute.call(c.sb, ["--version"]);
    expectExit(v, 0);
    expect(lines(v.out)).toEqual([`getty-bun ${RELEASE} bun ${REAL_VERSION}`]);
  });

  cmd("the .cmd rewritten while an entry runs through it (a reinstall with a longer release): the entry's exit code, not 9009", async () => {
    const c = await ready();
    const marker = join(c.sb.tmp, "sleeper-started.txt");
    const entry = join(c.work, "sleeper.js");
    await writeFile(entry, `await Bun.write(${JSON.stringify(marker)}, "1");\nawait Bun.sleep(3000);\nprocess.exit(7);\n`);
    const running = cmdRoute.call(c.sb, [entry], { timeoutMs: 120_000 }); // the call is its own process; only it is awaited
    await pollUntil(() => existsSync(marker), 90_000, "the sleeping entry to start");
    const cmdFile = join(binDir(c.sb), "getty-bun.cmd");
    const sizeBefore = (await readFile(cmdFile)).length;
    const next = join(binDir(c.sb), "getty-bun.cmd.new");
    await writeFile(next, cmdLauncher("0.3.4-with-a-much-longer-release-name.20260101", undefined).replaceAll("\n", "\r\n"));
    await rename(next, cmdFile);
    expect((await readFile(cmdFile)).length, "the rewrite is not longer").toBeGreaterThan(sizeBefore);
    const r = await running;
    expect(r.code, `stdout ${q(r.out)}, stderr ${q(r.err)}`).toBe(7);
  });
});
