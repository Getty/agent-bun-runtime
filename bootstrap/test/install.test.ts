// k106 (ADR 0017): the generated installers, install.sh (POSIX legs) and install.ps1 (Windows
// legs). Each is run into a temporary GETTY_HOME with a temporary HOME, `sh` reading install.sh
// from stdin as `curl | sh` does, install.ps1 as a script under the leg's PowerShell with
// GETTY_BUN_TEST_PATH_KEY, so the real HKCU\Environment is never edited. Neither installer
// installs Bun: every test also checks that nothing appeared under runtimes/.
//
// What the installers do with PATH is the point:
//   install.sh   <GETTY_HOME>/bin on PATH: nothing; else ~/.local/bin on PATH: a link there; else the
//                line to add is printed; nothing else outside GETTY_HOME is written.
//   install.ps1  <GETTY_HOME>\bin is appended to the user Path in the test key, keeping its registry
//                type and unexpanded entries.
//
// A test that cannot run on a leg is registered as a skip with the reason in its name.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/install.test.ts

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { lstat, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  IS_WIN,
  STARTER,
  cleanupAll,
  exists,
  expectExit,
  failureLine,
  lines,
  listDir,
  run,
  sandbox,
  snapshot,
  type RunResult,
  type Sandbox,
} from "./lib/harness";
import { testWhen } from "./lib/when";
import {
  INSTALL_PS1,
  INSTALL_SH,
  PS_FLAGS,
  RELEASE,
  binDir,
  deleteKeyRoot,
  envWith,
  installPs1,
  installSh,
  newKeyRoot,
  pathWith,
} from "./lib/launcher";

setDefaultTimeout(300_000);
afterAll(cleanupAll); // this file removes its own sandboxes
const KEY_ROOT = newKeyRoot("install");
afterAll(async () => {
  const code = await deleteKeyRoot(KEY_ROOT); // the test keys; reg.exe exits 1 when nothing was created
  if (code !== null && code !== 0 && code !== 1) console.warn(`[bootstrap-test] reg delete of ${KEY_ROOT} exited ${code}`);
});

const POSIX_ONLY = "install.sh runs on POSIX legs only (this is a Windows leg: install.ps1 is tested instead)";
const WINDOWS_ONLY = "install.ps1 runs on Windows legs only";
const posix = (name: string, fn: () => Promise<void>) => testWhen(!IS_WIN, POSIX_ONLY, `install.sh: ${name}`, fn);
const windows = (name: string, fn: () => Promise<void>) => testWhen(IS_WIN, WINDOWS_ONLY, `install.ps1: ${name}`, fn);

const q = (s: string) => JSON.stringify(s);

// ---------------------------------------------------------------------------------------
// install.sh

interface PosixCtx {
  sb: Sandbox;
  bin: string;
  launcher: string;
  local: string; // ~/.local/bin of the sandbox's HOME
  link: string; // ~/.local/bin/getty-bun
}

/** A sandbox plus the paths install.sh uses; ~/.local/bin is created only on request. */
async function posixCtx(o: { localBin?: boolean } = {}): Promise<PosixCtx> {
  const sb = await sandbox();
  const local = join(sb.userHome, ".local", "bin");
  if (o.localBin) await mkdir(local, { recursive: true });
  const bin = binDir(sb);
  return { sb, bin, launcher: join(bin, "getty-bun"), local, link: join(local, "getty-bun") };
}

/** lstat without following a link; null when nothing is there. */
async function entry(p: string) {
  try {
    return await lstat(p);
  } catch (e: any) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
}

/** What an install may not do: install Bun. */
async function expectNoBun(c: PosixCtx) {
  expect(await exists(join(c.sb.home, "runtimes")), "the installer created runtimes/ (it must not install Bun)").toBe(false);
}

/** The tree of the sandbox without GETTY_HOME: nothing of it may change by an install. */
async function outsideHome(c: PosixCtx): Promise<string[]> {
  const home = c.sb.home.slice(c.sb.tmp.length + 1);
  return (await snapshot(c.sb.tmp)).filter((l) => l !== `${home}/` && !l.startsWith(`${home}/`));
}

function expectInstalled(c: PosixCtx, r: RunResult) {
  expect(r.code, `stderr ${q(r.err)}`).toBe(0);
  expect(r.err, "stderr").toBe("");
  expect(r.out).toContain(c.launcher);
}

describe(`install.sh [${STARTER}]`, () => {
  posix("bin already on PATH: the launcher is written, no link, no startup line", async () => {
    const c = await posixCtx({ localBin: true }); // ~/.local/bin exists and is on PATH too: still no link
    const before = await outsideHome(c);
    const r = await installSh(c.sb, { env: { PATH: pathWith(c.sb, [c.bin, c.local]) } });
    expectInstalled(c, r);
    const st = await entry(c.launcher);
    expect(st?.isFile(), "the launcher is a regular file").toBe(true);
    expect((st!.mode & 0o755) === 0o755, `mode ${(st!.mode & 0o777).toString(8)}`).toBe(true);
    const text = await readFile(c.launcher, "utf8");
    expect(text.startsWith("#!/bin/sh\n")).toBe(true);
    expect(text).toContain(`launcher_release=${RELEASE}\n`);
    expect(await entry(c.link), "a link was made although bin is on PATH").toBeNull();
    expect(r.out, "a PATH line was printed although bin is on PATH").not.toContain("export PATH");
    expect(await outsideHome(c), "something outside GETTY_HOME changed").toEqual(before);
    await expectNoBun(c);
    expect(await listDir(c.bin), "bin holds the launcher only (no temporary file)").toEqual(["getty-bun"]);
  });

  posix("bin on PATH with a trailing slash counts as on PATH", async () => {
    const c = await posixCtx({ localBin: true });
    const r = await installSh(c.sb, { env: { PATH: pathWith(c.sb, [`${c.bin}/`, c.local]) } });
    expectInstalled(c, r);
    expect(await entry(c.link)).toBeNull();
    expect(r.out).not.toContain("export PATH");
  });

  posix("~/.local/bin on PATH: a symbolic link to the launcher; a re-run keeps it and replaces the launcher", async () => {
    const c = await posixCtx({ localBin: true });
    const env = { PATH: pathWith(c.sb, [c.local]) };
    const r1 = await installSh(c.sb, { env });
    expectInstalled(c, r1);
    expect((await entry(c.link))?.isSymbolicLink(), "~/.local/bin/getty-bun is no symbolic link").toBe(true);
    expect(await readlink(c.link)).toBe(c.launcher);
    expect(r1.out).not.toContain("export PATH");
    const first = await readFile(c.launcher);

    await writeFile(c.launcher, "#!/bin/sh\necho an older launcher\n"); // what an update replaces
    const r2 = await installSh(c.sb, { env });
    expectInstalled(c, r2);
    expect(await readlink(c.link), "the re-run changed the link").toBe(c.launcher);
    expect(Buffer.from(await readFile(c.launcher)).equals(Buffer.from(first)), "the re-run did not restore the launcher").toBe(true);

    // the link works as a command found on PATH
    const v = await run(["sh", "-c", "getty-bun --version"], { env: envWith(c.sb, env), cwd: c.sb.cwd, timeoutMs: 30_000 });
    expectExit(v, 0);
    expect(v.out).toMatch(new RegExp(`^getty-bun ${RELEASE.replaceAll(".", "\\.")} bun \\d+\\.\\d+\\.\\d+\n$`));
    await expectNoBun(c);
  });

  for (const [what, make] of [
    ["a regular file", async (c: PosixCtx) => writeFile(c.link, "not ours\n")],
    ["a link to another file", async (c: PosixCtx) => {
      const other = join(c.sb.tmp, "other-getty-bun");
      await writeFile(other, "other\n");
      await symlink(other, c.link);
    }],
    ["a dangling link", async (c: PosixCtx) => symlink(join(c.sb.tmp, "nowhere"), c.link)],
  ] as const) {
    posix(`~/.local/bin/getty-bun is ${what}: left alone, one line, exit 1 (the launcher is written)`, async () => {
      const c = await posixCtx({ localBin: true });
      await make(c);
      const before = await entry(c.link);
      const target = before!.isSymbolicLink() ? await readlink(c.link) : await readFile(c.link, "utf8");
      const r = await installSh(c.sb, { env: { PATH: pathWith(c.sb, [c.local]) } });
      expectExit(r, 1);
      const line = failureLine(r);
      expect(line).toContain(c.link);
      expect(r.out.includes("Linked"), `stdout ${q(r.out)}`).toBe(false);
      const after = await entry(c.link);
      expect(after!.isSymbolicLink()).toBe(before!.isSymbolicLink());
      expect(before!.isSymbolicLink() ? await readlink(c.link) : await readFile(c.link, "utf8"), "the foreign entry changed").toBe(target);
      expect((await entry(c.launcher))?.isFile(), "the launcher itself is written before the PATH step").toBe(true);
      await expectNoBun(c);
    });
  }

  posix("neither on PATH: the line to add is printed, nothing is written outside GETTY_HOME", async () => {
    const c = await posixCtx();
    const before = await outsideHome(c);
    const r = await installSh(c.sb); // sb.env.PATH holds neither <home>/bin nor ~/.local/bin
    expect(r.code, `stderr ${q(r.err)}`).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain(`export PATH="${c.bin}:$PATH"`);
    expect(r.out).toContain("shell startup file");
    expect((await entry(c.launcher))?.isFile()).toBe(true);
    expect(await outsideHome(c), "something outside GETTY_HOME changed (a startup file? ~/.local?)").toEqual(before);
    expect(await listDir(c.sb.userHome), "HOME was written to").toEqual([]);
    await expectNoBun(c);
  });

  posix("GETTY_HOME unset: the launcher goes to $HOME/.getty/bin", async () => {
    const c = await posixCtx();
    const r = await installSh(c.sb, { env: { GETTY_HOME: null } });
    expect(r.code, `stderr ${q(r.err)}`).toBe(0);
    const launcher = join(c.sb.userHome, ".getty", "bin", "getty-bun");
    expect((await entry(launcher))?.isFile(), `${launcher} missing`).toBe(true);
    expect(await exists(c.sb.home), "the sandbox's GETTY_HOME was used although it is unset").toBe(false);
  });

  posix("a re-run replaces the launcher and leaves no temporary file; a directory at its path fails, left alone", async () => {
    const c = await posixCtx();
    expect((await installSh(c.sb)).code).toBe(0);
    const first = await readFile(c.launcher);
    await writeFile(c.launcher, "#!/bin/sh\nexit 99\n");
    expect((await installSh(c.sb)).code).toBe(0);
    expect(Buffer.from(await readFile(c.launcher)).equals(Buffer.from(first)), "the launcher was not replaced").toBe(true);
    expect(await listDir(c.bin)).toEqual(["getty-bun"]);

    const d = await posixCtx();
    await mkdir(join(d.launcher, "inner"), { recursive: true });
    const r = await installSh(d.sb);
    expectExit(r, 1);
    expect(failureLine(r)).toContain(d.launcher);
    expect(await listDir(d.launcher), "the directory was touched").toEqual(["inner"]);
  });

  posix("a relative GETTY_HOME fails: one line, exit 1, nothing written", async () => {
    const c = await posixCtx();
    const before = await outsideHome(c);
    const r = await installSh(c.sb, { env: { GETTY_HOME: "relative/home" } });
    expectExit(r, 1);
    expect(failureLine(r)).toContain("GETTY_HOME");
    expect(r.out).toBe("");
    expect(await outsideHome(c)).toEqual(before);
    expect(await exists(join(c.sb.cwd, "relative"))).toBe(false);
  });

  for (const uname of ["MINGW64_NT-10.0-26100", "MSYS_NT-10.0-26100", "CYGWIN_NT-10.0-26100"]) {
    posix(`uname -s ${uname}: one line naming install.ps1, exit 1, nothing written`, async () => {
      const c = await posixCtx();
      const fake = join(c.sb.tmp, "fake-uname");
      await mkdir(fake, { recursive: true });
      await writeFile(join(fake, "uname"), `#!/bin/sh\nprintf '%s\\n' ${q(uname)}\n`, { mode: 0o755 });
      const r = await installSh(c.sb, { env: { PATH: pathWith(c.sb, [fake]) } });
      expectExit(r, 1);
      expect(failureLine(r)).toContain("install.ps1");
      expect(r.out).toBe("");
      expect(await exists(c.sb.home), "GETTY_HOME was created").toBe(false);
    });
  }

  posix("a download cut short runs nothing (the install is one call on the last line)", async () => {
    const c = await posixCtx();
    const whole = new Uint8Array(await readFile(INSTALL_SH));
    for (const cut of [0.3, 0.6, 0.95]) {
      const r = await installSh(c.sb, { script: whole.slice(0, Math.floor(whole.length * cut)) });
      expect(await exists(c.sb.home), `a script cut at ${cut} wrote into GETTY_HOME (exit ${r.code}, stderr ${q(r.err)})`).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------
// install.ps1 (Windows legs)

// One if/elseif/else statement: joined with "; " the elseif and else would be commands of their own.
const REG_SET = [
  "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:GBT_KEY)",
  [
    "if ($env:GBT_KIND -eq 'none') { if ($null -ne $k.GetValue('Path')) { $k.DeleteValue('Path') } }",
    "elseif ($env:GBT_KIND -eq 'DWord') { $k.SetValue('Path', [int]$env:GBT_VALUE, [Microsoft.Win32.RegistryValueKind]::DWord) }",
    "else { $k.SetValue('Path', $env:GBT_VALUE, [Microsoft.Win32.RegistryValueKind]$env:GBT_KIND) }",
  ].join(" "),
  "$k.Close()",
].join("; ");
const REG_GET = [
  "$o = @{ kind = $null; value = $null }",
  "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:GBT_KEY)",
  "if ($null -ne $k) { $v = $k.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "if ($null -ne $v) { $o.kind = $k.GetValueKind('Path').ToString(); $o.value = [string]$v }",
  "$k.Close() }",
  "ConvertTo-Json -Compress -InputObject $o",
].join("; ");

type Kind = "String" | "ExpandString" | "DWord";
interface RegValue {
  kind: string | null;
  value: string | null;
}

let keyCounter = 0;
const nextKey = () => `${KEY_ROOT}\\k${++keyCounter}\\Environment`;

let regSandbox: Promise<Sandbox> | null = null; // one sandbox for the registry helper's own PowerShell calls
async function psRegistry(script: string, env: Record<string, string>): Promise<RunResult> {
  const sb = await (regSandbox ??= sandbox());
  const r = await run([STARTER, ...PS_FLAGS, "-ExecutionPolicy", "Bypass", "-Command", `$ErrorActionPreference = 'Stop'; ${script}`], {
    env: { ...sb.env, ...env },
    cwd: sb.cwd,
    timeoutMs: 60_000,
  });
  expectExit(r, 0);
  return r;
}
const setPath = (key: string, kind: Kind | "none", value = "") => psRegistry(REG_SET, { GBT_KEY: key, GBT_KIND: kind, GBT_VALUE: value });
async function getPath(key: string): Promise<RegValue> {
  return JSON.parse((await psRegistry(REG_GET, { GBT_KEY: key })).out) as RegValue;
}

interface WinCtx {
  sb: Sandbox;
  bin: string; // the directory install.ps1 puts on Path: <GETTY_HOME>\bin
  key: string;
}
async function winCtx(): Promise<WinCtx> {
  const sb = await sandbox();
  return { sb, bin: binDir(sb), key: nextKey() };
}
const install = (c: WinCtx, env: Record<string, string | null> = {}) => installPs1(c.sb, c.key, { env });

describe(`install.ps1 [${STARTER}]`, () => {
  windows("writes the three launcher files (the .cmd with CRLF only, the others LF only, ASCII) and no Bun", async () => {
    const c = await winCtx();
    const r = await install(c);
    expect(r.code, `stdout ${q(r.out)}, stderr ${q(r.err)}`).toBe(0);
    expect((await listDir(c.bin)).sort()).toEqual(["getty-bun", "getty-bun-launcher.ps1", "getty-bun.cmd"]);
    const cmd = Buffer.from(await readFile(join(c.bin, "getty-bun.cmd")));
    const sh = Buffer.from(await readFile(join(c.bin, "getty-bun")));
    const ps1 = Buffer.from(await readFile(join(c.bin, "getty-bun-launcher.ps1")));
    for (const [name, b] of [["getty-bun.cmd", cmd], ["getty-bun", sh], ["getty-bun-launcher.ps1", ps1]] as const) {
      expect(b.every((x) => x < 128), `${name} is not ASCII`).toBe(true);
    }
    expect(cmd.toString("latin1").replaceAll("\r\n", "").includes("\n"), "a bare LF in getty-bun.cmd").toBe(false);
    expect(cmd.toString("latin1").replaceAll("\r\n", "").includes("\r"), "a bare CR in getty-bun.cmd").toBe(false);
    expect(cmd.toString("latin1")).toContain("getty-bun-launcher.ps1");
    expect(sh.includes(13), "CR in the sh launcher").toBe(false);
    expect(ps1.includes(13), "CR in the PowerShell launcher").toBe(false);
    expect(sh.toString().startsWith("#!/bin/sh\n")).toBe(true);
    expect(sh.toString()).toContain(`launcher_release=${RELEASE}\n`);
    expect(ps1.toString()).toContain(`$launcherRelease = '${RELEASE}'`);
    expect(await exists(join(c.sb.home, "runtimes")), "the installer created runtimes/").toBe(false);
    // a second run replaces the files and leaves no temporary file
    const r2 = await install(c);
    expect(r2.code, `stderr ${q(r2.err)}`).toBe(0);
    expect((await listDir(c.bin)).sort()).toEqual(["getty-bun", "getty-bun-launcher.ps1", "getty-bun.cmd"]);
  });

  windows("a missing Path value is created as REG_EXPAND_SZ holding the directory", async () => {
    const c = await winCtx();
    await setPath(c.key, "none"); // creates the key, no value
    const r = await install(c);
    expect(r.code, `stderr ${q(r.err)}`).toBe(0);
    expect(await getPath(c.key)).toEqual({ kind: "ExpandString", value: c.bin });
    expect(r.out).toContain("getty-bun status");
  });

  windows("REG_EXPAND_SZ keeps its kind and its unexpanded %USERPROFILE% entries; the directory is appended", async () => {
    const c = await winCtx();
    const before = "%USERPROFILE%\\bin;%SystemRoot%\\System32;C:\\Tools";
    await setPath(c.key, "ExpandString", before);
    const r = await install(c);
    expect(r.code, `stderr ${q(r.err)}`).toBe(0);
    expect(await getPath(c.key)).toEqual({ kind: "ExpandString", value: `${before};${c.bin}` });
  });

  windows("REG_SZ stays REG_SZ; a trailing semicolon is not doubled", async () => {
    const c = await winCtx();
    await setPath(c.key, "String", "C:\\Tools");
    expect((await install(c)).code).toBe(0);
    expect(await getPath(c.key)).toEqual({ kind: "String", value: `C:\\Tools;${c.bin}` });

    const d = await winCtx();
    await setPath(d.key, "String", "C:\\Tools;");
    expect((await install(d)).code).toBe(0);
    expect(await getPath(d.key)).toEqual({ kind: "String", value: `C:\\Tools;${d.bin}` });
  });

  windows("a second run does not add the directory twice", async () => {
    const c = await winCtx();
    await setPath(c.key, "ExpandString", "C:\\Tools");
    expect((await install(c)).code).toBe(0);
    const once = await getPath(c.key);
    const r = await install(c);
    expect(r.code, `stderr ${q(r.err)}`).toBe(0);
    expect(await getPath(c.key)).toEqual(once);
    expect(r.out).toContain("already on your user Path");
  });

  // the entry is already there in each of these forms: the value, its kind and the exit code stay
  const present: Array<[string, (bin: string) => string, Kind]> = [
    ["the same text", (b) => b, "String"],
    ["a trailing backslash", (b) => `${b}\\`, "String"],
    ["another case", (b) => b.toUpperCase(), "String"],
    ["in quotes", (b) => `"${b}"`, "String"],
    ["with forward slashes", (b) => b.replaceAll("\\", "/"), "String"],
    ["an environment variable that expands to it (REG_EXPAND_SZ)", () => "%GETTY_BUN_TEST_BASE%\\bin", "ExpandString"],
    ["an environment variable and a trailing backslash (REG_EXPAND_SZ)", () => "%GETTY_BUN_TEST_BASE%\\bin\\", "ExpandString"],
  ];
  for (const [label, form, kind] of present) {
    windows(`an entry already present as ${label}: Path is left alone`, async () => {
      const c = await winCtx();
      const before = `C:\\Tools;${form(c.bin)};C:\\More`;
      await setPath(c.key, kind, before);
      const r = await install(c, { GETTY_BUN_TEST_BASE: c.sb.home });
      expect(r.code, `stderr ${q(r.err)}`).toBe(0);
      expect(await getPath(c.key)).toEqual({ kind, value: before });
      expect(r.out).toContain("already on your user Path");
    });
  }

  windows("a Path value that is no string (REG_DWORD): one line on stderr, exit 1 as -File, the value left alone", async () => {
    const c = await winCtx();
    await setPath(c.key, "DWord", "5");
    const r = await install(c);
    expectExit(r, 1);
    expect(failureLine(r)).toMatch(/^getty-bun: .*Path/);
    expect(await getPath(c.key)).toEqual({ kind: "DWord", value: "5" });
  });

  windows("a failure ends the script with exit 1 and one getty-bun line on stderr (a relative GETTY_HOME)", async () => {
    const c = await winCtx();
    const r = await install(c, { GETTY_HOME: "relative\\home" });
    expectExit(r, 1);
    expect(failureLine(r)).toContain("GETTY_HOME");
    expect(await getPath(c.key), "the Path was edited after a failure").toEqual({ kind: null, value: null });
  });

  windows("a directory at a launcher file's path fails, left alone, and the Path is not edited", async () => {
    const c = await winCtx();
    await mkdir(join(c.bin, "getty-bun.cmd", "inner"), { recursive: true });
    const r = await install(c);
    expectExit(r, 1);
    expect(failureLine(r)).toContain("getty-bun.cmd");
    expect(await listDir(join(c.bin, "getty-bun.cmd"))).toEqual(["inner"]);
    expect(await getPath(c.key)).toEqual({ kind: null, value: null });
  });
});

// ---------------------------------------------------------------------------------------
// install.ps1 as users run it: `irm <url>/install.ps1 | iex`, here `Get-Content -Raw install.ps1 | iex`
// in a fresh session of the leg's PowerShell (nothing here is run on this host: first run is CI)

const psq = (w: string) => `'${w.replaceAll("'", "''")}'`;
/** The session: `cmd /c exit 42` first (so $LASTEXITCODE is 42), then install.ps1 through iex, then the facts. */
async function viaIex(c: WinCtx, env: Record<string, string | null>, facts: string[]): Promise<RunResult> {
  const script = [
    "& cmd.exe /d /c exit 42",
    "Write-Output ('PRE=' + $LASTEXITCODE)",
    `Get-Content -Raw ${psq(INSTALL_PS1)} | iex`,
    "Write-Output ('CODE=' + $LASTEXITCODE)",
    ...facts,
    "Write-Output 'AFTER'",
  ].join("; ");
  return run([STARTER, ...PS_FLAGS, "-ExecutionPolicy", "Bypass", "-Command", script], {
    env: envWith(c.sb, { GETTY_BUN_TEST_PATH_KEY: c.key, ...env }),
    cwd: c.sb.cwd,
    timeoutMs: 120_000,
  });
}

describe(`install.ps1 through iex [${STARTER}]`, () => {
  windows("a relative GETTY_HOME: one getty-bun line on stderr, $LASTEXITCODE 1, the session goes on", async () => {
    const c = await winCtx();
    const r = await viaIex(c, { GETTY_HOME: "relative\\home" }, []);
    expect(lines(r.out), `stdout ${q(r.out)}, stderr ${q(r.err)}`).toEqual(["PRE=42", "CODE=1", "AFTER"]);
    expect(failureLine(r)).toContain("GETTY_HOME");
    expect(await getPath(c.key), "the Path was edited after a failure").toEqual({ kind: null, value: null });
  });

  windows("a success: $LASTEXITCODE 0 although it was 42, the session Path gains <GETTY_HOME>\\bin, no function or variable leaks", async () => {
    const c = await winCtx();
    const text = await readFile(INSTALL_PS1, "utf8");
    const head = text.slice(0, text.indexOf("$launcherPs1 = @'")); // the installer's own functions; the here-strings carry the launchers'
    const functions = [...new Set([...head.matchAll(/^\s*function ([\w-]+)/gm)].map((m) => m[1]!))];
    const variables = ["launcherPs1", "launcherSh", "launcherCmd", "failed", "cause", "message"]; // the script block's own
    expect(functions.length, "no function names found in install.ps1").toBeGreaterThan(5);
    expect(variables).toContain("launcherPs1");
    const r = await viaIex(c, {}, [
      `Write-Output ('PATHHAS=' + (($env:Path -split ';') -contains ${psq(c.bin)}))`,
      `foreach ($n in ${functions.map(psq).join(",")}) { if (Get-Command $n -ErrorAction SilentlyContinue) { Write-Output ('LEAK-FUNCTION=' + $n) } }`,
      `foreach ($n in ${variables.map(psq).join(",")}) { if (Get-Variable -Name $n -ErrorAction SilentlyContinue) { Write-Output ('LEAK-VARIABLE=' + $n) } }`,
    ]);
    expect(r.err, "stderr").toBe("");
    expect(lines(r.out).filter((l) => /^(PRE|CODE|PATHHAS|LEAK|AFTER)/.test(l)), `stdout ${q(r.out)}`).toEqual(["PRE=42", "CODE=0", "PATHHAS=True", "AFTER"]);
    expect((await listDir(c.bin)).sort()).toEqual(["getty-bun", "getty-bun-launcher.ps1", "getty-bun.cmd"]);
    expect((await getPath(c.key)).value).toBe(c.bin);
  });
});
