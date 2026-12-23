---
name: getty-bun
description: "Use when a plugin hook fails with a 'getty-bun: ' or 'agent-bun-runtime: ' line, when checking or repairing the shared Bun under ~/.getty/runtimes/bun, or when running getty-bun.sh / getty-bun.ps1 run, run-ready, run-mcp, ensure or status by hand, when a plugin's MCP server shows no tools, or setting GETTY_HOME, GETTY_BUN_MIRROR, GETTY_BUN_LOCK_WAIT or GETTY_BUN_MCP_WAIT, or when installing, running or removing the user launcher getty-bun on PATH (getty-bun scripts/<name>.js, install.sh, install.ps1)."
---

# getty-bun

getty-bun is Getty's per-user Bun runtime for agent plugins. A plugin commits two
starters, `bootstrap/getty-bun.sh` (Linux, macOS) and `bootstrap/getty-bun.ps1` (Windows),
each pinned to one exact Bun version, and often the polyglot `bootstrap/getty-bun.cmd`,
which Claude Code hooks dot-source and which hands every call to one of the two. Every
hook calls a starter; it installs that Bun on first use and runs the plugin's bundled
entry with it; no Bun on PATH is involved, and a plugin's starters are its interface. For
skills and tools without a plugin root there is the user launcher `getty-bun` on PATH
(below, "Launcher"). Wiring a plugin: skill `getty-bun-install`; building an entry: skill
`getty-bun-integration`.

## Where the runtime lives

```
<GETTY_HOME>/runtimes/bun/<version>/<target>/bin/bun[.exe]   one immutable slot
<GETTY_HOME>/runtimes/bun/<version>/<target>/receipt.json
<GETTY_HOME>/runtimes/bun/.locks/<version>/<target>/          install lock, .installing
<GETTY_HOME>/runtimes/bun/.staging/<version>/<target>/<id>/  install stages; a leftover is safe to delete while no install runs
<GETTY_HOME>/cache/getty-bun/job1-clr<N>.dll[.failed]        Windows: ends Bun with PowerShell (k13); delete .failed and the next ensure retries
```

`GETTY_HOME` defaults to `~/.getty` (Windows: `%USERPROFILE%\.getty`). Targets:
`linux-x64`, `linux-x64-baseline` (no AVX2), `linux-aarch64`, `darwin-x64`,
`darwin-aarch64`, `windows-x64`, `windows-x64-baseline`. On Linux and Windows x64 the
starter uses whichever of the `-x64` and the `-baseline` slot exists, the `-x64` one
first, and reads the CPU only when neither does. On an x86_64 macOS shell it takes
`darwin-x64`, then `darwin-aarch64`, whichever slot exists (from 0.3.3); only with neither
does it ask `sysctl`, and a Rosetta shell on Apple silicon then installs `darwin-aarch64`.
An Intel Mac whose `GETTY_HOME` is shared with an Apple-silicon Mac and holds only the
`darwin-aarch64` slot takes that slot and cannot run it; remove the slot or give each Mac
its own `GETTY_HOME`.
Not supported: musl (Alpine), Windows on ARM; the starter fails with a message naming the
target. macOS (from agent-bun-runtime 0.2.0): the scenario suite passed on the CI runners
`macos-15` (arm64) and `macos-15-intel` (x64), agent-bun-runtime CI 46035250753; a Mac
desktop and a Rosetta shell: not checked. Plugins pinned to the same version share one slot;
another version installs beside it. Nothing removes old slots.

## The starter commands

Run from anywhere; the plugin root is the parent of the starter's directory.

```sh
sh <plugin>/bootstrap/getty-bun.sh status          # one JSON line on stdout, never installs
sh <plugin>/bootstrap/getty-bun.sh ensure          # install if missing; nothing on stdout
sh <plugin>/bootstrap/getty-bun.sh run <entry> ... # ensure, then the entry (what hooks call)
sh <plugin>/bootstrap/getty-bun.sh run-ready <entry> ...  # the entry if Bun is ready, else skip
sh <plugin>/bootstrap/getty-bun.sh run-mcp <entry> ...    # MCP server: the entry, else a stub
```

`run-ready` is for hooks with a short timeout: with the slot `ready` it is `run`; while
Bun is not installed yet it prints `getty-bun: Bun <version> <target> is not installed yet
(<slot>); run-ready skipped <entry>` on stderr, exits 0 and installs nothing. Such a
plugin installs from another hook (`SessionStart`); `ensure` by hand does the same.

`run-mcp` is what a plugin's MCP server declaration runs (Linux, macOS; from
agent-bun-runtime 0.2.0). It never installs: with the slot `ready` it is `run`; while Bun
is missing it waits up to `GETTY_BUN_MCP_WAIT` seconds (default 20) for the install a
`SessionStart` hook is doing; if Bun is still not there, or anything else fails, it prints
one `getty-bun: ` line on stderr and then serves a **stub**: an MCP server named
`getty-bun-stub` with no tools, whose `initialize` `instructions` carry the reason, until
the host ends the session. It does not exit before `initialize`, because Claude Code blocks
a server that does for about 15 minutes; only without `awk` on PATH there is no stub, and it
ends after the line with exit 1. On Windows `getty-bun.ps1 run-mcp` fails with
one line, exit 1 (not supported in 0.3.5).

On Windows: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File
"<plugin>\bootstrap\getty-bun.ps1" status` (same commands, same output, same exit codes;
keep the quotes, plugin paths often contain spaces).
The pinned version is the `# version` line of the pin block near the top of either file.

`status` prints `{"pin":"1.4.5","target":"linux-x64-baseline","slot":"…","state":"…"}`:

| `state` | Meaning | Next step |
|---|---|---|
| `ready` | Receipt matches pin and target, executable present | Nothing; a failing hook is the entry's problem |
| `missing` | No slot yet | `ensure`, or just wait for the next hook |
| `mismatch` | Something is at the slot path but not this pin's install | Every `run` fails closed; remove the slot directory named in `slot`, then `ensure` |
| `undeclared` | The plugin's pin block has a `# platforms` line without this platform; `target` and `slot` are `null` | Nothing: the plugin does not run here. `run`, `run-ready` and `ensure` exit 0 with one `getty-bun: ` line and install nothing; `run-mcp` serves its stub |

A slot is never repaired or overwritten in place: removing it is the repair. The fast path
does not look inside `bin/bun`; a damaged but non-empty binary shows `ready` and fails in
`run`: on Linux with the shell's error (exit 126 or similar), on Windows with
`getty-bun: cannot start <path to bun.exe>: …`, exit 1 (source-checked, not executed).
Remove the slot for that too.

## Launcher

`getty-bun` on PATH runs a script on the pinned Bun for callers without a plugin root: a
skill says `getty-bun scripts/<name>.js [args]` (agent-bun-runtime ADR 0017). It is the
starter (`getty-bun.sh`, on Windows `getty-bun.ps1`) in launcher mode, with the starter's pin, install, lock and slots; a plugin
and the launcher pinned to the same Bun share one slot. Plugins never use it.

Install once per user (running it again updates the launcher, and with it its Bun):

```sh
curl -fsSL https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.sh | sh
```

```powershell
irm https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.ps1 | iex   # Windows, PowerShell 5.1 or 7
```

If Windows PowerShell 5.1 cannot fetch it (a .NET Framework without TLS 1.2 by default;
derived, not checked), add TLS 1.2 to the session first:

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; irm https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.ps1 | iex
```

`install.sh` writes `<GETTY_HOME>/bin/getty-bun` and puts it on PATH: nothing more when
`<GETTY_HOME>/bin` is on `PATH`; else, with `~/.local/bin` on `PATH`, a link
`~/.local/bin/getty-bun` to it; else it prints the line
`export PATH="<GETTY_HOME>/bin:$PATH"` for the shell's startup file and edits nothing. It
does not install Bun; the first run or `getty-bun ensure` does. On Windows:

- `install.ps1` writes `<GETTY_HOME>\bin\getty-bun.cmd` (what a bare `getty-bun` runs in
  `cmd.exe` and PowerShell), `getty-bun-launcher.ps1` (the PowerShell launcher the `.cmd`
  starts with Windows PowerShell 5.1) and `getty-bun` (for Git Bash, MSYS2 and Cygwin; it
  hands the call to the `.ps1`), replacing earlier ones.
- It appends `<GETTY_HOME>\bin` to the user `Path` (`HKCU\Environment`, type and
  unexpanded entries kept) when missing, tells running programs, and adds it to the
  current session; other open terminals see it only once restarted.
- The `.cmd` runs PowerShell in the caller's console, which starts Bun with
  `CreateNoWindow`, so no window should open (source-checked; not checked on a desktop).
  In a batch file write `call getty-bun ...`.
- From PowerShell, never pass untrusted text as arguments to a bare `getty-bun`: an
  argument without a blank reaches `cmd.exe` unquoted, so a `&`, `|`, `<`, `>` or `^` in
  it acts as `cmd.exe` syntax (`getty-bun x.js 'a&calc'` starts `calc`). Pass data through
  a file or stdin (derived, not checked).
- After a failure under `iex` the session goes on and `$LASTEXITCODE` is 1 (0 after
  success).

```sh
getty-bun scripts/<name>.js [args...]  # run the file (relative to the cwd, or absolute); installs Bun on first use
getty-bun status                       # the starter's status JSON for the launcher's pin
getty-bun ensure                       # install the launcher's Bun if missing
getty-bun --version                    # getty-bun <release> bun <pin>
getty-bun --help                       # the usage line
```

The first argument is a file when it contains `/` or `\` or ends in `.js`; Bun gets its
absolute path, the working directory stays the caller's, stdout and the exit code are the
script's. Lines it prints, besides the starter's own (below):

- **`usage: getty-bun <file> [args...] | status | ensure | --version | --help`**, exit 1:
  no argument, an unknown word (`run`, `run-ready` and `run-mcp` are plugin commands, not
  launcher ones), or extra arguments after a word.
- **`<file> is not a readable regular file`**, exit 1: the path is wrong for the working
  directory, or names a directory; nothing was installed.
- From `install.ps1`: **`install.ps1 installs the launcher on Windows; …`** off Windows;
  **`the Path value in HKCU\Environment is …, not a string; …`**: the launcher is written,
  add `<GETTY_HOME>\bin` to the user `Path` by hand; **`cannot write …`** names the file.
- From `install.sh`: **`<~/.local/bin/getty-bun> exists and is not a link to <launcher>; it is
  left alone …`**, exit 1 after writing the launcher: remove that file or put
  `<GETTY_HOME>/bin` on PATH, then run it again. **`<GETTY_HOME>/bin/getty-bun is a
  directory; it is left alone …`**, exit 1, nothing written. **`under MINGW64_NT-… install the launcher
  from PowerShell with install.ps1: …`**: Git Bash, MSYS2 and Cygwin use `install.ps1`.
  **`GETTY_HOME must be an absolute path …`**: as for the starters.
- `getty-bun: command not found` (from the shell; PowerShell and cmd: "is not
  recognized"): the launcher's directory is not on PATH yet; open a new shell after adding
  the printed line (Windows: a new terminal after `install.ps1`).

Uninstall: remove `<GETTY_HOME>/bin/getty-bun`, and the `~/.local/bin/getty-bun` link or
the startup-file line. Windows: remove `getty-bun.cmd`, `getty-bun-launcher.ps1` and
`getty-bun` from `<GETTY_HOME>\bin`, and the `<GETTY_HOME>\bin` entry from the user `Path`
(Settings, "Edit environment variables for your account"). The slots under
`runtimes/bun` stay, shared with plugins; nothing removes them.

## Environment

| Variable | Effect |
|---|---|
| `GETTY_HOME` | Absolute path replacing `~/.getty`. One value per environment: different values mean separate stores and locks. Tests always set it to a temp dir. |
| `GETTY_BUN_MIRROR` | Base URL instead of GitHub's releases (`<mirror>/bun-v<version>/<archive>`). The pinned SHA256 still decides. |
| `GETTY_BUN_LOCK_WAIT` | Seconds a hook waits for another install's lock (default 300). |
| `GETTY_BUN_MCP_WAIT` | Seconds `run-mcp` waits for a missing slot before it serves the stub (default 20; keep it below the host's 30 s MCP start timeout). |

## What a failed hook shows

Two sources of one-line stderr messages, never on stdout (stdout is the hook's JSON):

- `getty-bun: <what failed and where>`, exit 1: the starter itself (install, lock, slot,
  pin). The starter never exits 2 for its own failures. Two `getty-bun: ` lines come with
  exit 0 and are no failure: `run-ready` skipping an entry while Bun is not installed, and
  a platform the pin's `# platforms` line does not list. Under `run-mcp` the line is
  followed by the stub server instead of an exit.
- `agent-bun-runtime: <CODE>: <message>`, exit 1, exit 2 when the entry chose
  `onFailure: "closed"`, or exit 0 with nothing on stdout when it chose
  `onFailure: "silent"`: the SDK inside the entry (`HOOK_INPUT_INVALID`,
  `HOOK_EFFECT_INVALID`, `HOOK_EFFECT_UNSUPPORTED`, `HANDLER_FAILED`, `OUTPUT_FAILED`,
  `INTERNAL_ERROR`; from 0.3.0 also `CONFIG_INVALID` and `CONFIG_UNREADABLE`, a plugin
  configuration the entry could not read). The starter passes the entry's exit code
  through unchanged.

How hosts show them:

- **Claude Code** reports a non-zero exit with stderr verbatim (measured by
  windows-developer). Exit 2 on `PreToolUse` or `UserPromptSubmit` blocks the tool call
  or prompt; exit 1 lets it go on. Exit 2 on `Stop` or `SubagentStop` keeps Claude
  working, blocks the compaction on `PreCompact`, stops the agentic loop on
  `PostToolBatch` and blocks `ConfigChange` (documented in Claude Code's hooks reference;
  only the `PreCompact` block executed, with a hand-written hook on 2.1.332): an entry
  that chose `"closed"` belongs on `PreToolUse` or `UserPromptSubmit` only.
- **Codex**, start hooks (`SessionStart`, `SubagentStart`): any non-zero exit fails the
  hook and discards stdout and stderr, so the line is not shown; the session goes on
  unless the hook is configured `onFailure: "block"`. On `UserPromptSubmit` and
  `PreToolUse` exit 2 with stderr blocks, stderr as the reason (source-checked, openai/codex
  `3f65e9f`). To see a hidden message, run the hook line by hand.

## Troubleshooting

Reproduce first: run the starter's `status`, then the hook's own command line by hand with
the same `GETTY_HOME`, and read the `getty-bun: ` line.

- **`timed out after N s waiting for the install lock …`**: another process installs the
  same slot (the message names its `.installing` record). Usually a slow download, or on
  AlmaLinux and RHEL 8 without an extractor a slow `dnf download` in front of it: wait
  and retry; the next session usually finds the slot ready. Never delete
  `.install.lock`; a dead holder's lock is released by the OS. A large `N` needs the
  host's hook `timeout` above `N` plus 300 s.
- **`download of … not started: only N s left of the install's time limit (lock wait + 270 s)`**
  or **`download of … stopped after N s at the install's time limit …`**: from 0.3.1, on Linux
  and macOS every install, a hook's or a manual `ensure` or `run` alike, ends by its start
  plus `GETTY_BUN_LOCK_WAIT` plus 270 s (570 s with the default wait), so it ends with
  this line before the host's hook timeout of 600 s kills it. The partial archive stays;
  run `ensure` again, as often as needed on a slow line: each start resumes the download
  where the last one stopped.
- **`download of … failed`** (offline, proxy, blocked GitHub): connect, or set
  `GETTY_BUN_MIRROR` to a mirror serving the same archives. The partial archive stays in
  `<GETTY_HOME>/runtimes/bun/.downloads/` and the next install resumes it; a checksum
  mismatch deletes it. A slot that is already
  `ready` needs no network: hooks keep working offline.
- **`download of … failed: refused the redirect … which is not https`** (from 0.3.4): the
  mirror, or GitHub's, redirected an https download to another scheme; the starters follow a
  redirect from https only to https. Nothing was requested at that target; point
  `GETTY_BUN_MIRROR` at an https mirror that stays on https.
- **`stopped by a signal before Bun started`** (POSIX starter; from 0.3.4 also during extraction):
  a HUP, INT or TERM ended the install; before 0.3.4 the line could be lost there (dash and
  BusyBox sh; bash for an INT). Exit 1; the stage is removed. Run `ensure` again.
- **`getty-bun.cmd cannot tell its own directory …`** (Windows; a plugin's `getty-bun.cmd`
  after 0.3.5, the user launcher's from 0.3.5): it found no
  `getty-bun.cmd` in the directory `cmd.exe` gave as its own. A plugin's was called by a
  quoted bare name through `PATH`, or renamed; the launcher's was renamed, or `cmd.exe`
  did not give it its directory. Call it by its full path and keep the name `getty-bun.cmd`.
- **`SystemRoot is not set …`** (Windows; the same files and versions): the host or a
  wrapper started it without the `SystemRoot` variable, which it needs to find Windows
  PowerShell. Pass the variable through (normally `C:\Windows`).
- **`checksum mismatch …`** or **`version mismatch …`**: the download is not the pinned
  archive (a proxy rewriting it, a wrong mirror). Nothing was published; fix the source,
  never the pin.
- **`slot … does not match the pin …`**: `status` shows `mismatch`. Remove that slot
  directory and run `ensure`.
- **`no Info-ZIP unzip, bsdtar or python3 found on PATH (BusyBox unzip is not used)…; one is needed to install Bun into …; install with: …`**:
  run the command at the end of the line (it fits the distribution, `sudo` first unless
  root), or install `bsdtar` or `python3`; BusyBox's `unzip` and a `python3` that cannot
  import `zipfile` (Debian's `python3-minimal`) do not count. From 0.3.1, on Debian and Ubuntu,
  and for a user other than root on Fedora and the RHEL family (`dnf download` needs
  `dnf-plugins-core` there), the starter first tries Info-ZIP `unzip` from the
  distribution's package, without root and only for the install (on apt without package
  lists after an `apt-get update` into private lists in staging); the line then says why
  that did not work: `the distribution's unzip package did not work (<step> failed: …)`,
  for example `apt-get update into private package lists failed: W: Failed to fetch …` (no
  network to the mirror), `… timed out after 120 s`, `dnf download unzip failed: timed
  out after 240 s` (a slow mirror; each next start tries again from the beginning, so
  install the package with the command instead) or `rpmkeys --checksig failed: …` (the
  package has no valid signature). `the distribution's unzip package was not fetched:
  only N s left of the install's time limit` means the lock wait used up too much of the
  install's time for dnf: run `ensure` again, or the command.
- **`neither curl nor wget found on PATH (BusyBox wget is not used)…; install with: …`**:
  run the command at the end of the line; it also installs `unzip` when no extractor is
  there either. BusyBox's `wget` (Alpine's) has no `--no-config` and does not count.
- **`uname not found on PATH; under Git Bash start bin\bash.exe or bash -l …`** (from 0.3.4):
  Git Bash started as `usr\bin\bash.exe` without a login shell has no `/usr/bin` on `PATH`;
  start `bin\bash.exe` or `bash -l`. Before 0.3.4 the line said only `uname failed`.
- **`… not found on PATH`**: the POSIX starter needs `sh`, `curl` or `wget`, the
  extractor above, `sha256sum` or `shasum`, and on Linux `flock` (util-linux), on macOS
  the system `perl`, to install; not to run a ready slot.
- **The entry behaves as if a project setting reached it**: it cannot. The starters run
  `bun --no-install --config=<empty file> --no-env-file <entry>` with `BUN_OPTIONS` and
  the preload, debugger, module-path and code-cache variables removed
  (`BUN_INSPECT_PRELOAD`, `BUN_INSPECT`, `BUN_INSPECT_CONNECT_TO`, `NODE_PATH`,
  `NODE_COMPILE_CACHE`, `BUN_INTERNAL_WEBVIEW_HOST`) and
  `BUN_RUNTIME_TRANSPILER_CACHE_PATH` set to `0`, so the project's `bunfig.toml`, `.env*`
  files and those variables never reach the entry. The same holds for every process the
  entry starts: a `node` or `npm` it runs has no `NODE_PATH` or `NODE_COMPILE_CACHE`, and
  `BUN_INSPECT` debugging does not work through the starter (run the slot's Bun by hand).
  The starters keep the user's values as `GETTY_BUN_ORIG_<name>` (from 0.3.0); an entry
  that starts a program needing them passes it the SDK's `restoreUserEnv(process.env)`.
  A Bun child process that the entry starts through `process.execPath` must pass the same
  flags and drop the same variables itself.
- **The plugin's MCP server has no tools** (in session 1, after an install or a Bun bump):
  Bun was not ready when the server started, and `run-mcp` served its stub. The host
  starts the MCP server in parallel to `SessionStart`, so the stub is expected when the
  install takes longer than the wait; the next session starts the real server. The
  stub's `instructions` carry the reason. If the next session still has no tools, run
  `status` and the server line by hand (`sh <plugin>/bootstrap/getty-bun.sh run-mcp <entry> <host>
  </dev/null`) with the host's `GETTY_HOME`: the line names the cause (`missing` that
  stays missing: `ensure`; `mismatch`: remove the slot). Under Codex the server sees
  `GETTY_HOME` and `GETTY_BUN_MIRROR` only if its declaration lists them in `env_vars`.
- **Hook works by hand but not in the host**: compare `GETTY_HOME` and what the default
  store comes from between your shell and the host process: `HOME` on Linux; on Windows
  the profile directory of the account the host runs as (`%USERPROFILE%`), never `HOME`.
  Then check the hook's `timeout` (Claude Code `UserPromptSubmit` defaults to
  30 s, too short for a first install).
