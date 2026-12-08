// k18: the Git Bash forwarding of getty-bun.sh (forward_to_powershell), on a POSIX host with a
// fake `uname` (MINGW64_NT...), a fake `cygpath` and a fake `powershell.exe` in front of PATH.
// Executed here, on Linux CI too; on Git Bash itself the forwarding is checked by the Windows
// legs (scenarios, entry-args, stdio, README "Git Bash, MSYS2 and Cygwin"). What a fake cannot
// show: that real MSYS/cygpath/PowerShell behave as the fakes do.
//
// Checked, each under dash, bash and (GETTY_BUN_TEST_BUSYBOX=/path/to/busybox) BusyBox sh:
//   - which `uname -s` forwards (MINGW*, MSYS*, CYGWIN*, *_NT-*) and that Linux does not,
//   - the PowerShell call: flags, `-File <cygpath -w of the ps1>`, then the arguments unchanged
//     (spaces, quotes, empty arguments, glob and dollar signs, a newline, a leading dash),
//   - GETTY_HOME: a POSIX one is converted with `cygpath -w` and exported; empty, relative,
//     Windows-style and unset ones reach PowerShell as they were; MSYS_NO_PATHCONV and
//     MSYS2_ARG_CONV_EXCL are set,
//   - PowerShell by $SYSTEMROOT (through `cygpath -u`) before powershell.exe on PATH,
//   - the failure lines (no ps1, no cygpath, cygpath cannot convert the ps1 or GETTY_HOME, no
//     PowerShell): one `getty-bun: ` line, exit 1, PowerShell never started,
//   - PowerShell's exit code, stdout and stderr, on both stdin paths,
//   - the stdin rule: a non-tty character device (/dev/null, /dev/zero) gives PowerShell an
//     empty pipe; a pipe, a file and a closed stdin are passed by exec.
// Not checked: a terminal on stdin (needs a pty; the `[ ! -t 0 ]` half of the rule).
//
// GETTY_BUN_TEST_FORWARD_STARTER=<file> runs the rows against that copy of getty-bun.sh instead of
// the real one: how a mutation of the forwarding is shown to fail (never mutate the real file).
//
//   bun test bootstrap/test/forwarding.test.ts          (the starter under test is always getty-bun.sh)

import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { BOOTSTRAP, IS_WIN, cleanupAll, lines, pathWithoutBun, run, type RunResult } from "./lib/harness";
import { testWhen } from "./lib/when";

setDefaultTimeout(60_000);
afterEach(cleanupAll); // nothing here makes a sandbox; every file that imports the harness says so (sandbox.test.ts)

const STARTER_SRC = process.env.GETTY_BUN_TEST_FORWARD_STARTER ?? join(BOOTSTRAP, "getty-bun.sh");
const ON = !IS_WIN;
const WHY = "the Git Bash forwarding is exercised through POSIX shells and fakes; not applicable on Windows";
const UNAME_DEFAULT = "MINGW64_NT-10.0-26100";

let base = "";
let n = 0;
beforeAll(async () => {
  if (ON) base = await mkdtemp(join(tmpdir(), "abr-k18-"));
});
afterAll(async () => {
  if (base) await rm(base, { recursive: true, force: true });
});

// --- shells under test -------------------------------------------------------------------

interface Shell {
  name: string;
  argv: string[] | null;
  missing: string;
}
function shells(): Shell[] {
  const bb = process.env.GETTY_BUN_TEST_BUSYBOX;
  return [
    { name: "dash", argv: tool("dash"), missing: "dash is not installed on this machine (CI installs it)" },
    { name: "bash", argv: tool("bash"), missing: "bash is not installed on this machine" },
    {
      name: "busybox sh",
      argv: bb && existsSync(bb) ? [bb, "sh"] : null,
      missing: bb
        ? `GETTY_BUN_TEST_BUSYBOX=${bb} does not exist`
        : "GETTY_BUN_TEST_BUSYBOX is not set (a BusyBox whose uname and unzip applets do not shadow PATH is needed; Debian's busybox-static shadows uname, k60)",
    },
  ];
}
function tool(name: string): string[] | null {
  const p = Bun.which(name, { PATH: pathWithoutBun() });
  return p ? [p] : null;
}

// --- fakes -------------------------------------------------------------------------------

const FAKE_CYGPATH = `#!/bin/sh
# -w/-a: "WIN(<path>)"; -u: $FAKE_SYSROOT_U; fails (empty, exit 1) for the argument $FAKE_CYGPATH_FAIL_ON
mode=
p=
for a in "$@"; do
  case $a in
    -w) mode=w ;;
    -u) mode=u ;;
    -a | --) ;;
    *) p=$a ;;
  esac
done
if [ -n "\${FAKE_CYGPATH_FAIL_ON+set}" ] && [ "$p" = "$FAKE_CYGPATH_FAIL_ON" ]; then exit 1; fi
if [ "$mode" = u ]; then printf '%s\\n' "$FAKE_SYSROOT_U"; else printf 'WIN(%s)\\n' "$p"; fi
`;

const fakePowerShell = (tag: string) => `#!/bin/sh
# records what it was started with under $FAKE_REC, then exits $FAKE_PS_EXIT
if [ -t 0 ]; then k=tty; elif [ -p /dev/stdin ]; then k=pipe; elif [ -c /dev/stdin ]; then k=chr; elif [ -f /dev/stdin ]; then k=file; elif [ -e /dev/stdin ]; then k=other; else k=none; fi
rec=$FAKE_REC
printf '%s' "$k" > "$rec/stdin-kind"
if [ "$k" = pipe ] || [ "$k" = file ]; then cat > "$rec/stdin"; fi
printf '${tag}' > "$rec/which"
: > "$rec/argv"
for a in "$@"; do printf '%s\\0' "$a" >> "$rec/argv"; done
if [ -n "\${GETTY_HOME+set}" ]; then printf '%s' "$GETTY_HOME" > "$rec/gettyhome"; fi
printf '%s' "\${MSYS_NO_PATHCONV-unset}" > "$rec/msys-pathconv"
printf '%s' "\${MSYS2_ARG_CONV_EXCL-unset}" > "$rec/msys-excl"
printf 'ps-out\\n'
printf 'ps-err\\n' >&2
exit "\${FAKE_PS_EXIT:-0}"
`;

const fakeUname = (real: string) => `#!/bin/sh
if [ -n "\${FAKE_UNAME+set}" ]; then printf '%s x86_64\\n' "$FAKE_UNAME"; else exec '${real}' "$@"; fi
`;

// --- one call -----------------------------------------------------------------------------

interface Opts {
  uname?: string | null; // null: the host's own uname (no forwarding)
  noPs1?: boolean;
  cygpath?: boolean;
  powershell?: boolean;
  sysroot?: boolean;
  psExit?: number;
  failOn?: "ps1" | "gettyhome";
  gettyHome?: string | null; // null: unset
  stdin?: "null" | "zero" | "closed" | "pipe" | "file" | "empty-pipe";
  args?: string[];
}
interface Called {
  r: RunResult;
  rec: string;
  root: string;
  ps1: string;
  seen: boolean;
  which: string;
  argv: string[];
  gettyHome: string | null;
  stdinKind: string;
  stdin: string;
  pathconv: string;
  excl: string;
}

async function call(shell: Shell, command: string, o: Opts = {}): Promise<Called> {
  const dir = join(base, `r${++n}`);
  const root = join(dir, "root");
  const bin = join(dir, "bin");
  const rec = join(dir, "rec");
  const sys = join(dir, "sys");
  await mkdir(root, { recursive: true });
  await mkdir(bin, { recursive: true });
  await mkdir(rec, { recursive: true });
  await cp(STARTER_SRC, join(root, "getty-bun.sh"));
  const ps1 = join(root, "getty-bun.ps1");
  if (!o.noPs1) await writeFile(ps1, "# not run: the fake powershell does not read it\n");
  const put = async (d: string, name: string, text: string) => {
    await mkdir(d, { recursive: true });
    await writeFile(join(d, name), text);
    await chmod(join(d, name), 0o755);
  };
  const realUname = Bun.which("uname", { PATH: pathWithoutBun() });
  if (!realUname) throw new Error("no uname on PATH");
  await put(bin, "uname", fakeUname(realUname));
  if (o.cygpath !== false) await put(bin, "cygpath", FAKE_CYGPATH);
  if (o.powershell !== false) await put(bin, "powershell.exe", fakePowerShell("path"));
  if (o.sysroot) await put(join(sys, "System32", "WindowsPowerShell", "v1.0"), "powershell.exe", fakePowerShell("systemroot"));

  const env: Record<string, string> = {
    PATH: `${bin}${delimiter}${pathWithoutBun()}`,
    HOME: dir,
    TMPDIR: dir,
    FAKE_REC: rec,
    FAKE_PS_EXIT: String(o.psExit ?? 0),
  };
  if (o.uname !== null) env.FAKE_UNAME = o.uname ?? UNAME_DEFAULT;
  if (o.gettyHome !== null) env.GETTY_HOME = o.gettyHome ?? join(dir, "getty home");
  if (o.sysroot) {
    env.SYSTEMROOT = "C:\\Win";
    env.FAKE_SYSROOT_U = sys;
  }
  if (o.failOn === "ps1") env.FAKE_CYGPATH_FAIL_ON = ps1;
  if (o.failOn === "gettyhome") env.FAKE_CYGPATH_FAIL_ON = env.GETTY_HOME!;

  const script = join(root, "getty-bun.sh");
  const inner = [...(shell.argv as string[]), script, command, ...(o.args ?? [])];
  const stdin = o.stdin ?? "null";
  const wrap = (redir: string) => ["/bin/sh", "-c", `exec "$@" ${redir}`, "sh", ...inner];
  let r: RunResult;
  if (stdin === "null") r = await run(inner, { env, cwd: dir });
  // Bun's own stdin pipe is a socket or a file to the child, so real pipes come from a wrapper shell
  else if (stdin === "pipe") r = await run(["/bin/sh", "-c", 'printf "from the caller\\n" | "$@"', "sh", ...inner], { env, cwd: dir });
  else if (stdin === "empty-pipe") r = await run(["/bin/sh", "-c", ': | "$@"', "sh", ...inner], { env, cwd: dir });
  else if (stdin === "zero") r = await run(wrap("</dev/zero"), { env, cwd: dir });
  else if (stdin === "closed") r = await run(wrap("<&-"), { env, cwd: dir });
  else {
    const f = join(dir, "stdin-file");
    await writeFile(f, "from a file\n");
    r = await run(wrap(`<'${f}'`), { env, cwd: dir });
  }

  const read = async (f: string) => (existsSync(join(rec, f)) ? readFile(join(rec, f), "utf8") : null);
  const argvRaw = await read("argv");
  return {
    r,
    rec,
    root,
    ps1,
    seen: argvRaw !== null,
    which: (await read("which")) ?? "",
    argv: argvRaw === null ? [] : argvRaw.split("\0").slice(0, -1),
    gettyHome: await read("gettyhome"),
    stdinKind: (await read("stdin-kind")) ?? "",
    stdin: (await read("stdin")) ?? "",
    pathconv: (await read("msys-pathconv")) ?? "",
    excl: (await read("msys2-excl")) ?? (await read("msys-excl")) ?? "",
  };
}

const FLAGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];

/** one failure line, exit 1, PowerShell never started, nothing on stdout */
function expectFailure(c: Called, fragment: string | RegExp) {
  expect(c.r.code, `stderr ${JSON.stringify(c.r.err)}`).toBe(1);
  const l = lines(c.r.err);
  expect(l.length, `stderr ${JSON.stringify(c.r.err)}`).toBe(1);
  expect(l[0]!.startsWith("getty-bun: ")).toBe(true);
  if (typeof fragment === "string") expect(l[0]).toContain(fragment);
  else expect(l[0]).toMatch(fragment);
  expect(c.r.out).toBe("");
  expect(c.seen, "PowerShell was started").toBe(false);
}

// --- the rows -----------------------------------------------------------------------------

for (const shell of shells()) {
  const row = (name: string, fn: () => Promise<void>) =>
    testWhen(ON && shell.argv !== null, ON ? shell.missing : WHY, `[${shell.name}] ${name}`, fn);

  describe(`k18: Git Bash forwarding of getty-bun.sh under ${shell.name}`, () => {
    for (const u of ["MINGW64_NT-10.0-26100", "MINGW32_NT-6.3", "MSYS_NT-10.0-26100", "CYGWIN_NT-10.0-26100", "MSYS2", "UCRT64_NT-10.0-26100", "CLANG64_NT-10.0"]) {
      row(`uname -s ${u} forwards`, async () => {
        const c = await call(shell, "status", { uname: u });
        expect(c.seen, `stderr ${JSON.stringify(c.r.err)}`).toBe(true);
        expect(c.r.code).toBe(0);
      });
    }

    row("a host uname that is no Windows one does not forward (the starter carries on as itself)", async () => {
      const c = await call(shell, "status", { uname: null });
      expect(c.seen, "PowerShell was started").toBe(false);
      expect(c.r.code, `stderr ${JSON.stringify(c.r.err)}`).toBe(0);
      expect(JSON.parse(c.r.out).pin).toBeDefined();
    });

    row("the PowerShell call: flags, -File <cygpath -w of the ps1>, then the arguments; its exit code, stdout and stderr are the caller's", async () => {
      const c = await call(shell, "run", { args: ["entries/a.ts", "x"], psExit: 7 });
      expect(c.argv).toEqual([...FLAGS, `WIN(${c.ps1})`, "run", "entries/a.ts", "x"]);
      expect(c.r.code).toBe(7);
      expect(c.r.out).toBe("ps-out\n");
      expect(c.r.err).toBe("ps-err\n");
      expect(c.which).toBe("path");
    });

    row("the arguments reach PowerShell unchanged: spaces, quotes, empty, glob, dollar, backslash, newline, dashes", async () => {
      const args = ["entries/a.ts", "a b", "", "it's", 'say "hi"', "*", "$HOME", "back\\slash", "two\nlines", "-x", "--", "  lead and trail  ", "~", ""];
      const c = await call(shell, "run", { args });
      expect(c.argv).toEqual([...FLAGS, `WIN(${c.ps1})`, "run", ...args]);
    });

    row("a POSIX GETTY_HOME becomes the cygpath -w form and is exported", async () => {
      const c = await call(shell, "ensure", { gettyHome: "/tmp/some dir/getty-home" });
      expect(c.gettyHome).toBe("WIN(/tmp/some dir/getty-home)");
    });

    for (const [label, value] of [["empty", ""], ["relative", "rel/home"], ["Windows-style", "C:\\Users\\x\\.getty"]] as const) {
      row(`a ${label} GETTY_HOME passes unchanged (getty-bun.ps1 rejects the first two)`, async () => {
        const c = await call(shell, "ensure", { gettyHome: value });
        expect(c.gettyHome).toBe(value);
      });
    }

    row("an unset GETTY_HOME stays unset", async () => {
      const c = await call(shell, "ensure", { gettyHome: null });
      expect(c.seen).toBe(true);
      expect(c.gettyHome).toBeNull();
    });

    row("MSYS_NO_PATHCONV=1 and MSYS2_ARG_CONV_EXCL=* reach PowerShell", async () => {
      const c = await call(shell, "status");
      expect(c.pathconv).toBe("1");
      expect(c.excl).toBe("*");
    });

    row("PowerShell from $SYSTEMROOT (cygpath -u) wins over powershell.exe on PATH", async () => {
      const c = await call(shell, "status", { sysroot: true });
      expect(c.which).toBe("systemroot");
    });

    row("no getty-bun.ps1 next to the starter: one line naming it", async () => {
      const c = await call(shell, "status", { noPs1: true });
      expectFailure(c, "which is missing");
      expect(c.r.err).toContain("getty-bun.ps1");
    });

    row("no cygpath: one line", async () => {
      expectFailure(await call(shell, "status", { cygpath: false }), "needs cygpath");
    });

    row("cygpath cannot convert the ps1: one line", async () => {
      expectFailure(await call(shell, "status", { failOn: "ps1" }), "cygpath cannot convert");
    });

    row("cygpath cannot convert GETTY_HOME: one line naming it", async () => {
      const c = await call(shell, "status", { failOn: "gettyhome", gettyHome: "/tmp/unconvertible" });
      expectFailure(c, "cygpath cannot convert GETTY_HOME '/tmp/unconvertible'");
    });

    row("no PowerShell (no $SYSTEMROOT one, no powershell.exe or pwsh.exe on PATH): one line", async () => {
      expectFailure(await call(shell, "status", { powershell: false }), "needs Windows PowerShell");
    });

    // the stdin rule
    for (const [label, stdin, kind] of [
      ["/dev/null", "null", "pipe"],
      ["/dev/zero (another character device)", "zero", "pipe"],
    ] as const) {
      row(`stdin ${label}: PowerShell gets an empty pipe, its exit code is the caller's`, async () => {
        const c = await call(shell, "status", { stdin, psExit: 9 });
        expect(c.stdinKind).toBe(kind);
        expect(c.stdin).toBe("");
        expect(c.r.code).toBe(9);
        expect(c.r.out).toBe("ps-out\n");
        expect(c.r.err).toBe("ps-err\n");
        expect(c.argv.slice(-1)).toEqual(["status"]);
      });
    }

    row("stdin a pipe: passed by exec, the caller's bytes arrive", async () => {
      const c = await call(shell, "status", { stdin: "pipe", psExit: 9 });
      expect(c.stdinKind).toBe("pipe");
      expect(c.stdin).toBe("from the caller\n");
      expect(c.r.code).toBe(9);
    });

    row("stdin a pipe closed at once: passed by exec, reads as empty", async () => {
      const c = await call(shell, "status", { stdin: "empty-pipe" });
      expect(c.stdinKind).toBe("pipe");
      expect(c.stdin).toBe("");
    });

    row("stdin a file: passed by exec, the file arrives", async () => {
      const c = await call(shell, "status", { stdin: "file" });
      expect(c.stdinKind).toBe("file");
      expect(c.stdin).toBe("from a file\n");
    });

    row("stdin closed: passed by exec (no empty pipe)", async () => {
      const c = await call(shell, "status", { stdin: "closed", psExit: 3 });
      expect(c.seen, `stderr ${JSON.stringify(c.r.err)}`).toBe(true);
      expect(c.stdinKind).toBe("none");
      expect(c.r.code).toBe(3);
    });
  });
}

test("the starter under test exists", () => {
  expect(existsSync(STARTER_SRC), STARTER_SRC).toBe(true);
});
