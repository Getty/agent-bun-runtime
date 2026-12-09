---
name: getty-bun-bootstrap
description: Use when writing, testing or reviewing the getty-bun starters (bootstrap/getty-bun.sh, bootstrap/getty-bun.ps1), the version table, the pin render or the bootstrap scenario suite.
---

# getty-bun bootstrap

The starter is the only thing that installs Bun. It runs before Bun, Node or Python
exist: `getty-bun.sh` needs POSIX `sh`, `curl` or `wget`, Info-ZIP `unzip`, else `bsdtar`,
else `python3` (the extractor, run without the caller's `UNZIP`, `UNZIPOPT`, `ZIPINFO`,
`ZIPINFOOPT`, `TAR_READER_OPTIONS`, `TAR_WRITER_OPTIONS`, python3 with `-I`; never BusyBox's
`unzip`; else Info-ZIP `unzip` from the distribution's package, fetched into staging on
Debian and Ubuntu, and not as root on Fedora and the RHEL family, on apt without package
lists after an `apt-get update` into private lists in staging, signature-checked, bounded,
under the download's watch; ADR 0016), `sha256sum` (or
`shasum -a 256`) and `flock` (macOS: `perl`, which ships there); without a fetcher or
extractor its one line ends with the distribution's package command. Every install, by a
hook or by hand, ends by its start plus the lock wait plus 270 s (`date +%s`; apt at most
180 s, dnf at most 240 s and never more than the time left minus 60 s, Bun's download the
rest, curl `--max-time` or wget under `timeout --foreground`; the `.part` stays; ADR 0016). `getty-bun.ps1` needs Windows PowerShell 5.1 or 7 (skill
`getty-bun-windows`). Interface and scenarios: [docs/plan.md](../../../docs/plan.md),
"Starter interface" and "Phase 1 scenarios".

## Invariants

- **One pin.** The starter carries one rendered pin block: the Bun version and the
  SHA256 per target, generated from `bootstrap/versions.json`. Both starters read the
  same block format; nothing else selects a version.
- **Slots.** `<GETTY_HOME>/runtimes/bun/<version>/<target>/bin/bun[.exe]` plus
  `receipt.json`. Locks in `runtimes/bun/.locks/<version>/<target>/.install.lock`,
  staging in `runtimes/bun/.staging/<version>/<target>/<id>/` on the same filesystem (from
  0.3.3, k64: the lock holder first removes that target's whole staging directory, by its
  built path, never a glob; earlier starters' `.staging/<id>/` stay); from 0.2.0 the archive
  downloads to `runtimes/bun/.downloads/<version>/<target>/<archive>.part`, only under
  the lock, and an interrupted install resumes it (a checksum mismatch deletes it). `GETTY_HOME`
  defaults to `~/.getty` (Windows: the user profile's `.getty`, not `$HOME`).
- **Publish once.** Stage, verify, then one atomic rename of the whole slot directory,
  receipt included. A published slot is never overwritten or repaired in place; a slot
  that does not match fails closed with a message naming the path.
- **Absolute executable.** Run the slot's Bun by absolute path as
  `bun --no-install --config=<empty file> --no-env-file <entry>` (the staging probe:
  `--config=<empty file> --no-env-file --version`), with `BUN_OPTIONS`,
  `BUN_INSPECT_PRELOAD`, `BUN_INSPECT`, `BUN_INSPECT_CONNECT_TO`, `NODE_PATH`,
  `NODE_COMPILE_CACHE` and
  `BUN_INTERNAL_WEBVIEW_HOST` removed and `BUN_RUNTIME_TRANSPILER_CACHE_PATH` set to `0`
  (from 0.2.0, k46) in Bun's environment before Bun starts and no
  `cd`. The empty file is `/dev/null` in `getty-bun.sh` and
  `<GETTY_HOME>\runtimes\bun\.config\bunfig.toml` in `getty-bun.ps1`. Why: the hook's
  cwd is the user's project, whose `bunfig.toml`, `.env*` and `BUN_OPTIONS` would
  otherwise reach the entry; the other variables load code or move it outside the
  plugin, and `--config` does not touch them: a preload, the debugger, bare specifiers
  resolved outside the plugin, cache directories whose entries Bun restores as code, a
  macOS webview host that never runs the entry
  ([bootstrap/README.md](../../../bootstrap/README.md), "Starting Bun: no project
  configuration"). Never PATH, a `current` link, `bun upgrade`, `bunx` or a shebang.
  The user's values of those variables are kept first as `GETTY_BUN_ORIG_<name>` with
  `GETTY_BUN_ENV_SAVED=1` (outermost starter only; ADR 0014).
- **Lock.** One process holds the OS lock across download, verify and publish (`flock`
  on Linux, `flock(2)` through `perl` on fd 9 on macOS, where there is no `flock(1)`;
  `FileShare.None` on Windows). Waiters block, bounded by
  `GETTY_BUN_LOCK_WAIT` (default 300 s), then re-check the slot. `.installing` is
  diagnostics, not ownership. Never delete a lock because a PID looks dead. Close the
  lock descriptor (Windows: dispose the stream) before Bun starts for the entry, so an
  entry never holds the lock (scenario 2b). `getty-bun.sh` has fd 9 open only in the
  install's command group, which ends before the exec of Bun; inside it the download,
  the extractor and the staging `bun --version` probe run with `9>&-`. `getty-bun.ps1` disposes
  the stream right after publish, before Bun starts again. In both, only the staging
  probe runs Bun while the lock is held.
- **Integrity.** SHA256 from the pin block, never from a file next to the archive.
  Verify before unpacking; the archive must hold exactly the expected member plus the
  directory entries of its parents (Bun's archives carry `bun-<target>/`), extracted by
  name; `bun --version` must equal the pin before publishing.
- **Fast path.** No network, no hashing, no Bun start: receipt present, version and
  target match, executable a non-empty file. Full verification, `bun --version`
  included, happens at install. On Windows x64 the fast path does not detect the CPU
  (below).
- **Exit codes.** 0 when ready; 1 for every starter failure, with one `getty-bun: `
  stderr line saying what failed and where. Never 2 for the starter's own failures;
  `run` passes the entry's code through unchanged, 2 included. On Windows that code is
  0-255: Bun 1.4.5 itself exits with the low byte.
- **Same behavior.** Both starters pass the same scenario suite with the same exit
  codes and the same `status` JSON keys. A difference is a bug in one of them, with one
  deliberate exception (`k19`): `getty-bun.ps1` probes `bun --version` once more after
  publish and exits 1 if the published `bun.exe` does not run (antivirus can hold or
  quarantine it); the slot stays published, the next call takes the fast path.
  `getty-bun.sh` gets no such probe: POSIX has no such hazard to report.

## Target detection

Linux and macOS (`getty-bun.sh`, from 0.2.0): `uname -sm` (`x86_64` -> `x64`,
`aarch64`/`arm64` -> `aarch64`). On macOS x86_64 the fast path takes the first slot that
exists of `darwin-x64`, then `darwin-aarch64` (from 0.3.3, k71); only with neither does it
fork `/usr/sbin/sysctl -n sysctl.proc_translated`, and `1` (a Rosetta shell) selects
`darwin-aarch64`. Limit: an Intel Mac whose `GETTY_HOME` is shared with an Apple-silicon
Mac and holds only `darwin-aarch64` takes that slot and every `run` fails on the exec
(`bootstrap/README.md`, "Limit: slot first on an x86_64 macOS"). Evidence: executed on
Linux with a faked `uname` and a counting `sysctl` (`bootstrap/test/darwin-sysctl.test.ts`,
only where `unshare -rm` works; else it skips, as on macOS, where SIP keeps `/usr/sbin`
read-only): the `macos-15-intel` leg shows the slot path works, not that `sysctl` stays
uncalled; that is not checked on macOS. On Linux x64 the fast path takes the first slot that
exists of `linux-x64`, then `linux-x64-baseline`, as on Windows; only with neither does
it read the first `flags` line of `/proc/cpuinfo` (one `sed`, never a shell `read` loop:
that cost 26 ms per hook): no `avx2` or unreadable -> baseline. An install whose
`linux-x64` probe exits 132 (SIGILL) publishes nothing; `linux-x64-baseline` then
installs under its own lock, as on Windows (install path only, k12). macOS has `darwin-x64`
and `darwin-aarch64`, no baseline. musl is not a target: detect it and fail with a
message. A `# platforms` line in the pin block that does not list the OS ends `run`,
`run-ready` and `ensure` with exit 0 before detection; `status` says `undeclared`.

Windows (skill `getty-bun-windows`): only `AMD64` is supported. The fast path takes the
first slot that exists of `windows-x64`, then `windows-x64-baseline`; a mismatching one
fails closed, never skipped. Only with neither present does the starter detect AVX2
(`Add-Type`; no answer -> baseline), for an install or `status`. An x64 probe that dies
with an illegal instruction publishes nothing; the baseline then installs under its own
lock. Details: [bootstrap/README.md](../../../bootstrap/README.md), "Windows starter".

Under Git Bash, MSYS or Cygwin
(`uname -s` `MINGW*`, `MSYS*`, `CYGWIN*` or any `*_NT-*`, which covers MSYS2's UCRT64
and CLANG64) the `sh` starter forwards to the PowerShell one and does nothing itself.

## Tests

The scenario suite is `bun:test` code that spawns the starter under test: `sh
bootstrap/getty-bun.sh` on POSIX, `powershell` and `pwsh` with
`-NoProfile -NonInteractive -ExecutionPolicy Bypass -File bootstrap/getty-bun.ps1` on
Windows. The harness Bun is never the Bun under test. Downloads go to a local fixture
server through `GETTY_BUN_MIRROR` (real archive cached, corrupt and extra-member
archives built by the test); one CI job downloads from GitHub.

## From 0.2.0

- `run-ready <entry>`: `run` when the slot is ready; a missing slot exits 0 with one
  stderr line and touches nothing (no lock, staging or download). For hot hooks with
  short timeouts; a `SessionStart` hook installs.
- `bootstrap/getty-bun.cmd`: the polyglot for Claude Code on Windows (ADR 0010), no pin,
  delivered unchanged through the template; dash re-runs its line under bash. Details:
  `bootstrap/README.md`, "Polyglot".
- `# platforms` line in the pin block (`vars.bun_platforms`): on an undeclared platform
  `run`, `run-ready`, `ensure` exit 0; `status` says `undeclared`.
