# Installation locking and recovery

The starters `getty-bun.sh` and `getty-bun.ps1` (agent-bun-runtime `bootstrap/`, phase 1) implement these requirements on Linux and Windows, and from 0.2.0 on macOS; consumers do not write locking code. Use this reference to review or extend the starters in agent-bun-runtime. The layout, metadata, and recovery rules are Getty's design; linked OS documentation supports the underlying primitives. "Executed, scenario N" means agent-bun-runtime's suite in CI 45603412444 ([contract.md](contract.md), status); macOS (until the 0.2.0 CI legs ran), WSL, network filesystems and real desktops are not checked.

## Separate the mutex from its status

Coordinate each exact version and artifact target through a stable control directory outside the published runtime slot (`<store>` is `<GETTY_HOME>/runtimes`):

```text
<store>/bun/.locks/<version>/<target>/.install.lock
<store>/bun/.locks/<version>/<target>/.installing
```

Use `.install.lock` as the permanent backing file for an OS-backed exclusive mutex. Use `.installing` as readable status. Its existence, absence, age, or recorded PID never grants ownership. All plugins targeting the same slot must use the same canonical path, protocol, and compatible locking mechanism.

Never unlink, replace, rename, or garbage-collect the mutex file or its containing control directory during concurrent operation. Otherwise, an existing waiter can retain the old file while a new contender locks a replacement. This is a design consequence of the documented [Unix open-file-description lock semantics](https://man7.org/linux/man-pages/man2/flock.2.html).

## Bootstrap and backend requirements

Acquire locks, inspect state, and write metadata using available OS bootstrap tools. Neither Bun nor Node may be required before the first Bun installation. Do not compile or download a custom lock helper as an implicit prerequisite.

Capability-probe the selected backend and its required mode before mutating installation state. Backends:

| Platform | Backend and required behavior |
| --- | --- |
| Linux (MVP, built) | `getty-bun.sh` with util-linux [`flock`](https://man7.org/linux/man-pages/man1/flock.1.html) (`-x -w <wait> -E 3`) on descriptor 9, which only the install's command group has open; the download, the extractor (`unzip`, `bsdtar` or `python3`), the tools that fetch the distribution's `unzip` package when none is on `PATH` (`apt-get`, `dpkg-deb`, `dnf`, `rpmkeys`, `rpm2archive`, `tar`; in the background under the download's watchdog, like the download) and the `bun --version` probe run with `9>&-`, and the descriptor is closed before Bun starts. Require exclusive BSD-style locking; do not silently select `--fcntl`, whose locks are independent of BSD-style locks. Executed (scenarios 2, 2b, 3). |
| Windows (MVP, built) | `getty-bun.ps1` with [`.NET File.Open`](https://learn.microsoft.com/en-us/dotnet/api/system.io.file.open?view=netframework-4.8.1) and `OpenOrCreate`, `ReadWrite`, [`FileShare.None`](https://learn.microsoft.com/en-us/dotnet/api/system.io.fileshare?view=netframework-4.7.2), kept in a variable for the whole critical section, disposed right after publishing and in a `finally` around that section, before Bun starts. Waiting is a retry every 200 ms until the deadline; a sharing or lock violation means held, any other error fails. Not a named mutex: `Local\` is per logon session, and the lock must belong to the store path. Runs on Windows PowerShell 5.1 and PowerShell 7. Executed (scenarios 2, 2b, 3). |
| Git Bash, MSYS, Cygwin (built) | `getty-bun.sh` forwards to `getty-bun.ps1` (paths through `cygpath -w`) and does no locking or download of its own, so a slot has exactly one lock implementation. Executed (scenario 11: same slot and lock). |
| WSL | Linux, with its own store under the WSL home; never a Windows `bun.exe` or the Windows lock. Not checked. |
| macOS (from 0.2.0, built) | `getty-bun.sh` takes the same BSD-style [`flock(2)`](https://man7.org/linux/man-pages/man2/flock.2.html) lock on the same descriptor 9 through the system `perl` (`/usr/bin/perl`, core modules `Fcntl` and `Time::HiRes`): perl locks the inherited descriptor with `LOCK_EX \| LOCK_NB`, polling every 50 ms until `GETTY_BUN_LOCK_WAIT` runs out, then exits 3 as `flock -E 3` does; the lock stays with the open file when perl exits and is released when the install's command group closes descriptor 9, before Bun starts. macOS ships no `flock(1)`; [`lockf(1)`](https://raw.githubusercontent.com/apple-oss-distributions/shell_cmds/main/lockf/lockf.1) runs a command under a lock and cannot lock the starter's own descriptor, and `shlock` decides by PID, which this contract forbids. Executed on macOS, agent-bun-runtime CI 46035250753, `macos-15` (arm64) and `macos-15-intel` (x64) with the system perl: scenarios 2, 2b and 3 (four parallel `ensure` with one download; the test takes the lock with perl while the entry runs; a perl fixture holds the lock and `GETTY_BUN_LOCK_WAIT=2` runs out). Before that on Linux, in a copy of the starter forced onto the perl lock (perl 5.40.1): timeout after 2024 ms with `GETTY_BUN_LOCK_WAIT=2`, three parallel `run`s sharing one download, mutual exclusion with `flock(1)` both ways. |

Distinguish contention from permission errors, unsupported operations, and other I/O failures. A timeout reports busy; it does not authorize breaking a lock. If no supported backend exists, stop before installation. Do not substitute PID-based unlinking or an independently chosen directory lock.

## Bounded wait

Waiters try the mutex for at most `GETTY_BUN_LOCK_WAIT` seconds (default 300); after acquiring it they re-check the slot before installing. A waiter whose wait runs out fails with one stderr line and exit 1, naming `.installing` if it exists, and leaves no partial slot (executed, scenario 3); the starter never exits 2 for its own failures. The wait must stay below the host hook timeout (Codex and Claude Code document 600 s for most command hooks), and the consumer sets hook timeouts above the lock wait plus one download: a waiter that acquires the lock after a crashed holder downloads itself (from 0.3.1, on Linux without an extractor, after fetching the distribution's `unzip` package; ADR 0016). From 0.3.1 `getty-bun.sh` bounds every install by its start plus the lock wait plus 270 s, so a waiter that gets the lock only after the full wait still has 270 s, and with the default 300 s an install ends by 570 s, inside a hook timeout of 600; one that reaches the limit fails with one line and exit 1, and the next start resumes its download. A holder that runs longer than the lock wait (a slow `dnf download` on RHEL 8 plus the download) makes the waiters of that moment fail once with the lock-wait line; the next session finds the slot ready. Concurrent first hooks after a plugin install or update are the normal case: exactly one downloads and publishes, the others wait and reuse.

## Record the installation owner

Phase 1 fixed the record (agent-bun-runtime `bootstrap/README.md`, "Install lock and `.installing`"): the eight fields below, written after acquiring the mutex as a complete temporary file renamed in the same directory. `installId` is the staging directory's name. `processStartToken` and `environmentId` are `null` where the OS does not provide them; on Windows they are `start-filetime:<n>` and `<machine>/windows/<SID>`, and `processName` is `powershell` or `pwsh`. Executed: the record during an install and a timed-out waiter naming it (interface tests). The POSIX form:

```json
{
  "schemaVersion": 1,
  "pid": 12345,
  "processName": "sh",
  "processStartToken": "boot:<boot id>/start-ticks:<n>",
  "installId": "<staging directory name>",
  "environmentId": "<hostname>/linux/uid-<uid>",
  "requestedVersion": "1.4.5",
  "target": "linux-x64-baseline"
}
```

Record the actual coordinator's PID and executable/process name, plus a unique `installId` for this attempt. A wrapper's PID or a download subprocess's name is insufficient. Represent unavailable `processStartToken` as `null`; do not invent precision.

Interpret start identity within its host, boot, and execution environment. Include the boot identity in a boot-relative start token; keep `environmentId` stable across ordinary reboots of the same configured local environment. A reboot alone must not turn a compatible store into a foreign store. Linux exposes process start information through [`/proc`](https://www.kernel.org/doc/html/latest/filesystems/proc.html); Windows exposes [`Process.StartTime`](https://learn.microsoft.com/dotnet/api/system.diagnostics.process.starttime). A name is descriptive, and a PID can be reused. A differing start token identifies a different process; it still does not authorize deleting a held lock. Missing, inaccessible, or coarse identity information means unknown. Never kill a process automatically from this record.

## Acquisition, publication, and cleanup

1. Acquire the exclusive mutex for the requested version and target.
2. Re-read the marker and runtime state after acquisition. Another installer may have completed while this process waited.
3. Validate an existing published runtime; reuse it if valid. Reconcile orphan metadata under the mutex.
4. Create a unique attempt directory and publish the current `.installing` record. Never reuse another attempt's working directory.
5. Download, verify, and publish according to [contract.md](contract.md), retaining protection through all shared-state mutations. Downloads follow the same rule (from 0.2.0): the archive is written only by the lock holder, to `<store>/bun/.downloads/<version>/<target>/<archive>.part`, which an interrupted install leaves for the next holder to resume and a checksum mismatch deletes. `getty-bun.sh` runs the fetcher in the background with descriptor 9 closed, beside a watchdog that stops it within about a second once the starter is gone, so a SIGKILL leaves no download running (executed, agent-bun-runtime CI 46040193580 at `30401e0`, on the POSIX legs linux-x64, linux-arm64, `macos-15` and `macos-15-intel`: `bootstrap/test/resume.test.ts`, "SIGKILL of the starter during a download leaves no curl or wget it started running about 3 s later"; Windows runs `taskkill /T /F` instead); `getty-bun.ps1` downloads in process. Limit: a killed starter that its parent has not reaped yet counts as alive, so its fetcher runs on until the reap and can append to the `.part` while the next holder resumes it; the pinned checksum then fails that install and deletes the file (inferred from the source, not executed).
6. Remove this attempt's marker while still holding the mutex, then release the lock. Keep `.install.lock` permanently. **Close the lock descriptor (Windows: dispose the stream) before starting Bun.** A descriptor without close-on-exec survives the `exec` ([execve(2)](https://man7.org/linux/man-pages/man2/execve.2.html)), and a `flock` lock belongs to the open file description ([flock(2)](https://man7.org/linux/man-pages/man2/flock.2.html)); otherwise Bun holds the install lock for the entry's whole run, and waiters run into `GETTY_BUN_LOCK_WAIT`. Our rule, derived from those semantics; executed (scenario 2b on every leg).

Normal cleanup holds the mutex: both starters remove `.installing` before they release the lock, on success and on every failure (`bootstrap/README.md`). A cleanup that runs after release (a delayed handler, which the starters do not have) must reacquire, recheck that `installId` still matches, and only then delete; otherwise it could delete a newer owner's marker. A token check without serialization remains a check-then-delete race.

## Recovery and process lifetime

Successful mutex acquisition authorizes recovery within a known compatible store. No conforming installer still owns that critical section. An empty, truncated, or malformed marker may therefore be recovered under the mutex, including a crash during initialization. While the mutex is held elsewhere, malformed or absent metadata only limits diagnostics.

Two recovery contenders must acquire the same mutex and re-read state; only the winner repairs it. After a crash following successful publication, validate the runtime and clean orphan status instead of reinstalling automatically.

As built (`bootstrap/README.md`): a holder stopped by HUP, INT or TERM removes its `.installing` and its stage (executed, agent-bun-runtime CI 46040193580 at `30401e0`, POSIX legs, `bootstrap/test/resume.test.ts`: after SIGTERM during the download no stage is left and the `.part` stays; after SIGKILL the `.part` stays and the next install resumes it; HUP and INT during an install and the removal of `.installing` are not asserted, source-checked only). One killed outright (SIGKILL, power loss) leaves both; the next holder overwrites `.installing`. From 0.3.3 (card `k64`) each install stages in `runtimes/bun/.staging/<version>/<target>/<id>/`, and the next holder of that target's lock removes the target's whole staging directory (one recursive delete of the path it builds, never a glob or a listing; a failed delete is ignored) before it creates its own stage: an install stages only under that lock, so every entry there is stale. The fast path deletes nothing; a leftover stays until the next install of its target. Stages of starters before 0.3.3, `runtimes/bun/.staging/<id>/`, are never removed automatically (the entry does not say which version and target it belongs to); such a stage is safe to delete by hand while no install runs, since no published slot refers to it (`bootstrap/README.md`, "Staging per target"; `bootstrap/test/staging-cleanup.test.ts`: executed on Linux with `getty-bun.sh`, and with `getty-bun.ps1` on the Windows test machine, 2026-12-09, Windows PowerShell 5.1.26100 and pwsh 7.6.11, 5 of 5 tests each). Deleting stale stages is safe because no holder ever publishes from an old stage: after a SIGKILL only the download's watchdog (for up to about 6 s) and, on Debian, apt's method can still write, and only into their own old `<id>`; the new holder stages in a fresh `<id>`, so such a late write fails or leaves a leftover for the next holder.

Keep every shared-state writer protected for its entire lifetime. Do not assume a supervising lock wrapper survives its child. Either retain lock protection in surviving writers, or restrict workers to unique private staging paths with no publication authority. On Windows, publish inside the PowerShell process retaining the stream, with `[System.IO.Directory]::Move`; antivirus can hold a freshly written `.exe`, so retry moves and deletes on a sharing violation, bounded (about 10 s), then fail (built; the retry is not checked). Never fall back to copying into a slot. Keep staging ids short (MAX_PATH). Never reuse a previous stage or publish from it; deleting stale stages is safe only under the target's lock (above).

Candidate rules beyond the phase 1 gate, not built: stop automatic takeover for an unsupported schema, an inconsistent requested version/target, or a foreign `environmentId` until compatible coordination is established. The built starters do not read a previous `.installing` before they overwrite it; the mutex alone serializes them. Do not adopt unknown legacy writers merely because their PID appears absent. Restrict the prototype to a local store with validated locking semantics; network shares, synchronized homes, WSL/native sharing, and cross-container access require separate verification. The [`flock` documentation](https://man7.org/linux/man-pages/man1/flock.1.html) explicitly describes filesystem-dependent limitations. Metadata and elapsed time cannot compensate for an unavailable or incompatible mutex.
