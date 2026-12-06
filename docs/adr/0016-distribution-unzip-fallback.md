# 0016: The POSIX starter falls back to the distribution's unzip package

Status: accepted, 2026-12-06 (owner decision after the beta report of 2026-12-06: name the
package command, and without root fetch the extractor from the distribution's own package;
hub decisions after the review of the same day for the signature check, the limits and
root). Extends [0002](0002-install-on-demand.md) and [0007](0007-starter-rules-after-phase-1.md);
amends nothing in them.

## Context

`getty-bun.sh` needs an extractor for Bun's zip: Info-ZIP `unzip`, `bsdtar` or `python3`.
A fresh `debian:trixie-slim` has none of them, nor `curl`; a beta tester's container
lacked `unzip`, and the install failed with a line that named the candidates but no way
to get one. The user often cannot or will not become root in such a place, and a hook
cannot ask. Until 0.3.0-rc.2 the starter talked to one network source only, Bun's release
on GitHub, checked against the pinned SHA256.

## Decision

- **The line names the command.** Without a fetcher or an extractor, the one `getty-bun: `
  line ends with `; install with: <command>` for the distribution in `/etc/os-release`
  (`apt-get update && apt-get install -y`, `dnf install -y`, or `yum install -y` where the
  dnf family has no `dnf`, `zypper install -y`, `pacman -Syu --noconfirm`, `apk add`;
  `sudo` before each part unless root). The starter never installs into the system.
- **A second network source, only as the last extractor.** With a fetcher but none of the
  three extractors on `PATH`, the starter fetches Info-ZIP `unzip` from the distribution's
  own package, from the mirrors the system is configured for (its `sources.list` or dnf
  repositories and its proxy settings): `apt-get download` and `dpkg-deb -x` on Debian and
  Ubuntu, `dnf download`, `rpmkeys` and `rpm2archive` on Fedora and RHEL-like systems.
  Without package lists, apt first runs `apt-get update` into private lists. Other
  distributions get only the command; musl (Alpine) is no target.
- **The distribution's verification, made strict.** apt checks `InRelease` against the
  keys its sources name and the package against the hash in those lists. dnf checks the
  repository metadata, and the starter then requires
  `rpmkeys --checksig --define '_pkgverify_level signature'` to pass against the keys in
  the rpm database: without the define, rpm 4.14 (RHEL 8) passes a package that has no
  signature on its digests alone. The unpacked binary must then pass the same Info-ZIP
  probe as an `unzip` on `PATH`, and Bun's archive is checked exactly as with any other
  extractor (pinned SHA256 first, then its members).
- **Staging only.** The package, the lists, apt's and dnf's state, cache, logs and
  temporary files live in the install's staging directory
  (`runtimes/bun/.staging/<id>/unzip/`) and go with it on every exit; the store keeps no
  `unzip`, and the next install fetches it again. Nothing outside `GETTY_HOME` may remain
  or change. Where a tool cannot be kept inside, the starter undoes what it can prove is
  its own, or does not use the tool:
  - dnf 4 as a user creates `/var/tmp/dnf-<user>-<random>/` for its locks whatever its
    cache setting; the starter removes the one this run created (after a `SIGKILL` its
    watchdog does) and never one that was there before (dnf reuses that one). The mtime of
    `/var/tmp` stays changed.
  - As root, dnf and `rpmkeys` still write system state (`/var/cache/dnf/packages.db`,
    rpm's database environment), so root gets no dnf fallback: the line with the command
    (without `sudo`) is enough, since root can run it.
  - apt runs without its binary cache and with its update hooks cleared, as root too, and
    every apt call, the check whether the lists know `unzip` included, runs under the lock
    with `TMPDIR` in staging: apt writes a `clearsigned.message.*` into `TMPDIR`, else into
    `/tmp`, whenever it reads an `InRelease`.
- **Bounded and stoppable.** The network steps have a time limit (apt: 120 s update, 60 s
  download; dnf: 180 s), and every package tool runs in the background under the same
  watch as Bun's download: a signal the starter handles stops the tool and ends the
  install at once with its one line, and after a `SIGKILL` of the starter no tool runs
  for more than about a second.

## Consequences

- The hook budget of 0007 grows: a consumer sets the hook timeout above the lock wait
  plus one install, which on a system without an extractor is the fallback (at most
  180 s) and one download. With the default lock wait of 300 s and the `SessionStart`
  timeout of 600 s, 120 s remain for Bun's download in the worst case
  ([docs/plan.md](../plan.md), "Starter interface").
- An install without an extractor depends on the distribution's mirrors as well as on
  GitHub, takes longer (seconds with apt and package lists, up to about 150 s with dnf on
  RHEL 8, which fetches the repository metadata into staging) and repeats that for every
  new Bun version.
- dnf 4 (RHEL 8 and 9) needs the `download` command from `dnf-plugins-core`; without it
  the line names the failed step and the command.
- A `SIGKILL`ed install leaves its staging directory, the fallback's included (no garbage
  collection in the MVP), as it already did for the download.
- The scenario suite covers the apt path with fakes on Debian-like hosts; the dnf path and
  the real tools are covered by the Docker probe `bootstrap/test/distro-unzip-probe.sh`,
  which compares a snapshot of `/` before and after.
- `contractVersion` stays 1: no new command, variable or exit code; only the text of the
  one line grows.
