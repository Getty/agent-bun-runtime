// The POSIX starter without any extractor or fetcher on PATH (k77 follow-up, beta
// 2026-12-06): its one getty-bun line names the package command for the distribution from
// /etc/os-release (sudo first unless root; for apt always with apt-get update first, which
// a fresh container needs), and on Debian and Ubuntu it fetches unzip from
// the distribution's own packages (apt-get download, dpkg-deb -x) into the staging
// directory, uses it there by absolute path and removes it with the staging directory.
// Without package lists (a fresh container, an image whose lists were deleted) apt-get
// update first fills private lists in the staging directory (-o Dir::State, Dir::Cache).
//
// apt-get, dpkg-deb and id are fakes here: no test reaches a package mirror. The fake
// dpkg-deb "unpacks" this machine's Info-ZIP unzip (or one that is not Info-ZIP), so the
// starter's own probe and member check run on a real unzip. The fallback for dnf (Fedora,
// AlmaLinux) and the real apt-get are covered by the Docker probe
// bootstrap/test/distro-unzip-probe.sh (a snapshot of / before and after), not here.
//
// sh on Linux only, and only where /etc/os-release names a Debian-like system (Debian here,
// Ubuntu on CI): the command in the line comes from that file, which a test cannot replace.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { archiveInfo, loadRealTable } from "./lib/table";
import { onPath, onlyTools } from "./lib/tools";
import { fileEntry, readZip, writeZip } from "./lib/zip";
import {
  HOST_PLATFORM,
  REAL_VERSION,
  STARTER,
  archivePath,
  cleanupAll,
  expectExit,
  descendantsOf,
  failureLine,
  fixtureArchive,
  hostTargets,
  killRecorded,
  lines,
  pollUntil,
  publishedTargets,
  realRoutes,
  sandbox,
  sha256Hex,
  snapshot,
  stagingDir,
  stagingLeft,
  startServer,
  startLive,
  starter,
  starterCmd,
  status,
  stillRunning,
  tableForArchives,
  track,
  type ProcFact,
  type Sandbox,
} from "./lib/harness";

setDefaultTimeout(300_000);
afterEach(cleanupAll); // this file removes its own sandboxes and servers

const realTable = loadRealTable();

/** ID and ID_LIKE of this machine name a Debian-like system (what the starter calls apt). */
function aptFamily(): boolean {
  if (HOST_PLATFORM !== "linux") return false;
  const f = existsSync("/etc/os-release") ? "/etc/os-release" : "/usr/lib/os-release";
  if (!existsSync(f)) return false;
  const words: string[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    const m = /^(ID|ID_LIKE)=(.*)$/.exec(l);
    if (m) words.push(...m[2]!.replace(/^["']|["']$/g, "").split(/\s+/));
  }
  // the first word the starter knows decides, as in its distro_family
  for (const w of words) {
    if (w === "debian" || w === "ubuntu") return true;
    if (["fedora", "rhel", "centos", "suse", "sles", "arch", "alpine"].includes(w) || w.startsWith("opensuse")) return false;
  }
  return false;
}

const realUnzip = STARTER === "sh" ? await onPath("unzip") : null;
const realInfoZip =
  realUnzip !== null && Bun.spawnSync([realUnzip, "-v"], { stdin: "ignore", stderr: "ignore" }).stdout.toString().includes("Info-ZIP");
const skip = STARTER !== "sh" || !aptFamily() || !realInfoZip;
const why = STARTER !== "sh" ? "sh only" : !aptFamily() ? "not a Debian-like Linux" : "no Info-ZIP unzip here";
const sudo = process.getuid?.() === 0 ? "" : "sudo ";

function serve(routes: Record<string, Uint8Array>) {
  const s = startServer(routes);
  track(() => s.stop());
  return s;
}

/**
 * lists: the system has package lists (apt-get download --print-uris finds unzip);
 * update: how "apt-get -o Dir::State=<dir> -o Dir::Cache=<dir> update" into private lists ends
 * (ok: writes a Packages file there; unreachable: exits 0 with apt's warning and no lists, as
 * apt-get update does when the mirror cannot be reached; partial: writes the lists but exits 100
 * with an error for another source; hang: records its PID in <tmp>/fakes/update.pid and sleeps);
 * download: how "apt-get download unzip" ends, which also needs lists: the system's, or the
 * private ones its -o Dir::State names (stale: the system's lists name a version the mirror no
 * longer has, 404; with private lists it works).
 */
type AptMode = { lists: boolean; download: "ok" | "fail" | "stale"; update?: "ok" | "fail" | "unreachable" | "partial" | "hang" };

/**
 * Fakes of apt-get and dpkg-deb in <tmp>/fakes, logging each call (arguments, cwd and, for
 * apt-get, TMPDIR) to <tmp>/fakes/log. `unzipSrc`: the file the fake dpkg-deb unpacks as usr/bin/unzip.
 */
async function aptFakes(sb: Sandbox, mode: AptMode, unzipSrc: string) {
  const dir = join(sb.tmp, "fakes");
  await mkdir(dir, { recursive: true });
  const log = join(dir, "log");
  const update = {
    ok: `echo packages >"$state/lists/fake_Packages"; echo cache >"$cache/pkgcache.bin"; exit 0`,
    fail: `echo 'E: The repository http://deb.example trixie InRelease is not signed.' >&2; exit 100`,
    partial: `echo packages >"$state/lists/fake_Packages"; echo 'E: Failed to fetch https://third.example/dists/stable/InRelease  403  Forbidden' >&2; exit 100`,
    // like apt-get, it stops its children (the methods) when it gets a TERM
    hang: `echo $$ >'${join(dir, "update.pid")}'; trap 'kill $! 2>/dev/null; exit 143' TERM; sleep 60 & wait $!; exit 0`,
    unreachable: `echo "W: Download is performed unsandboxed as root as file '$state/lists/partial/deb.example_InRelease' couldn't be accessed by user '_apt'. - pkgAcquire::Run (13: Permission denied)" >&2; echo 'W: Failed to fetch http://deb.example/debian/dists/trixie/InRelease  Could not connect to deb.example:80 - connect (111: Connection refused)' >&2; echo 'W: Some index files failed to download. They have been ignored, or old ones used instead.' >&2; exit 0`,
  }[mode.update ?? "ok"];
  await writeFile(
    join(dir, "apt-get"),
    `#!/bin/sh
printf 'apt-get %s | %s | %s\\n' "$*" "$(pwd)" "\${TMPDIR-}" >>'${log}'
state= cache= conf= prev=
for a in "$@"; do
  case $a in
    Dir::State=*) state=\${a#Dir::State=} ;;
    Dir::Cache=*) cache=\${a#Dir::Cache=} ;;
  esac
  [ "$prev" = -c ] && conf=$a
  prev=$a
done
lists=${mode.lists ? 1 : "''"}
if [ -n "$state" ]; then
  lists=
  [ -f "$state/lists/fake_Packages" ] && lists=1
fi
case " $* " in
  *" --print-uris "*)
    [ -n "$lists" ] && { echo "'http://deb.example/pool/u/unzip/unzip_6.0_amd64.deb' unzip_6.0_amd64.deb 1 SHA256:00"; exit 0; }
    echo 'E: Unable to locate package unzip' >&2; exit 100 ;;
  *" update "*)
    [ -n "$state" ] && [ -n "$cache" ] && [ -d "$state/lists/partial" ] && [ -d "$cache/archives/partial" ] ||
      { echo "fake apt-get: update without private Dir::State and Dir::Cache: $*" >&2; exit 98; }
    # the system's update hooks (Debian images: docker-clean's rm in /var/cache/apt; Ubuntu:
    # command-not-found, update-notifier) run unless a -c file read last clears all five lists
    for h in Pre-Invoke Post-Invoke Post-Invoke-Success Post-Invoke-Stats Auth-Failure; do
      [ -n "$conf" ] && grep -qx "#clear APT::Update::$h;" "$conf" || { echo "$h" >>'${join(dir, "hooks-ran")}'; }
    done
    ${update} ;;
  *" download unzip "*)
    [ -n "$lists" ] || { echo 'E: Unable to locate package unzip' >&2; exit 100; }
    ${{
      ok: `printf 'not really a deb' >unzip_6.0_amd64.deb; exit 0`,
      fail: `echo 'E: Failed to fetch http://deb.example/pool/u/unzip/unzip_6.0_amd64.deb  404  Not Found' >&2; exit 100`,
      stale: `[ -n "$state" ] || { echo 'E: Failed to fetch http://deb.example/pool/u/unzip/unzip_6.0-28_amd64.deb  404  Not Found' >&2; exit 100; }; printf 'not really a deb' >unzip_6.0_amd64.deb; exit 0`,
    }[mode.download]} ;;
esac
echo "fake apt-get: unexpected call $*" >&2
exit 99
`,
    { mode: 0o755 },
  );
  await writeFile(
    join(dir, "dpkg-deb"),
    `#!/bin/sh
printf 'dpkg-deb %s\\n' "$*" >>'${log}'
[ "$1" = -x ] && [ -f "$2" ] || { echo "fake dpkg-deb: unexpected call $*" >&2; exit 2; }
mkdir -p "$3/usr/bin" && cp '${unzipSrc}' "$3/usr/bin/unzip" && chmod 755 "$3/usr/bin/unzip"
`,
    { mode: 0o755 },
  );
  return {
    tools: { "apt-get": join(dir, "apt-get"), "dpkg-deb": join(dir, "dpkg-deb") },
    calls: async () => (existsSync(log) ? (await readFile(log, "utf8")).split("\n").filter((l) => l !== "") : []),
  };
}

/** A fake `id` that reports root for -u (and nothing else is asked of it). */
async function rootId(sb: Sandbox): Promise<string> {
  const p = join(sb.tmp, "fake-id");
  await writeFile(p, `#!/bin/sh\n[ "$1" = -u ] && { echo 0; exit 0; }\nexec /usr/bin/id "$@"\n`, { mode: 0o755 });
  return p;
}

/** An unzip that is not Info-ZIP: like BusyBox's, it has no -v (nor -Z1). */
async function notInfoZip(sb: Sandbox): Promise<string> {
  const p = join(sb.tmp, "not-info-zip");
  await writeFile(p, `#!/bin/sh\necho "unzip: invalid option -- 'Z'" >&2\nexit 1\n`, { mode: 0o755 });
  return p;
}

/**
 * Waits until the hanging fake update (mode "hang") runs below the starter `pid` and returns
 * its processes: timeout(1), the fake apt-get and its sleep. Not the watchdog's `sleep 1`,
 * which ends by itself within a second.
 */
async function hangingUpdate(sb: Sandbox, pid: number): Promise<ProcFact[]> {
  const pidFile = join(sb.tmp, "fakes", "update.pid");
  await pollUntil(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"), 30_000, "the fake apt-get update to start");
  const fake = Number(readFileSync(pidFile, "utf8").trim());
  await pollUntil(() => descendantsOf(fake).some((k) => /^sleep/.test(k.comm)), 10_000, "the fake's sleep to start");
  const kids = descendantsOf(pid);
  const own = [...kids.filter((k) => k.pid === fake || /^timeout/.test(k.comm)), ...descendantsOf(fake)];
  expect(own.some((k) => k.pid === fake), `the fake apt-get ${fake} is no descendant of the starter: ${JSON.stringify(kids)}`).toBe(true);
  expect(own.some((k) => /^timeout/.test(k.comm)), `no timeout among ${JSON.stringify(kids)}`).toBe(true);
  return own;
}

async function memberSha(target: string, member: string): Promise<string> {
  const e = readZip(await fixtureArchive(target)).find((x) => x.name === member);
  if (!e) throw new Error(`fixture of ${target} has no ${member}`);
  return sha256Hex(e.method === 8 ? new Uint8Array(inflateRawSync(e.raw)) : e.raw);
}

describe.skipIf(skip)(`no extractor on PATH, Debian-like [${STARTER}]${skip ? ` (skipped: ${why})` : ""}`, () => {
  test("without package lists: apt-get update into private lists in staging, then the install; nothing left", async () => {
    // the beta tester's case: an image with curl whose apt lists were deleted
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "ok", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 0);
    expect(r.err).toBe("");
    const st = await status(sb, { env });
    expect(st.state).toBe("ready");
    const calls = await apt.calls();
    const update = calls.find((c) => / update \|/.test(c));
    expect(update).toBeDefined();
    const staging = stagingDir(sb) + "/";
    const opt = (c: string, name: string) =>
      [...c.matchAll(/-o ([^ ]+)/g)].map((m) => m[1]!).find((o) => o.startsWith(`${name}=`))?.slice(name.length + 1);
    expect(opt(update!, "Dir::State")!.startsWith(staging)).toBe(true);
    expect(opt(update!, "Dir::Cache")!.startsWith(staging)).toBe(true);
    const dl = calls.find((c) => / download unzip \|/.test(c));
    expect(opt(dl!, "Dir::State")).toBe(opt(update!, "Dir::State"));
    expect(dl!.split(" | ")[1]!.startsWith(staging)).toBe(true);
    // the system's apt update hooks did not run (they write outside staging, as root too)
    expect(existsSync(join(sb.tmp, "fakes", "hooks-ran"))).toBe(false);
    expect(update!).toMatch(/ -c \S+\/unzip\/apt\/apt\.conf /);
    // no binary cache (as root apt-get would write it to /var/cache/apt), temporary files in staging
    for (const c of calls.filter((c) => c.startsWith("apt-get "))) expect(c).toContain(" -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= ");
    // every apt-get call, the --print-uris checks included: apt writes clearsigned.message.*
    // into TMPDIR (else /tmp) while it reads InRelease (strace, debian:trixie-slim)
    for (const c of calls.filter((c) => c.startsWith("apt-get "))) expect(c.split(" | ")[2]!.startsWith(staging)).toBe(true);
    // lists, cache and package went with the staging directory
    expect(await stagingLeft(sb)).toEqual([]);
    expect((await snapshot(sb.home)).filter((l) => /unzip|\.deb|Packages|pkgcache|lists/.test(l))).toEqual([]);
    expect(server.archives()).toBe(1);
  });

  test("the private apt-get update fails: one line with apt's message and the command, no Bun download", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "fail", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(r.out).toBe("");
    const line = failureLine(r);
    expect(line).toContain("no Info-ZIP unzip, bsdtar or python3 found on PATH (BusyBox unzip is not used), and the distribution's unzip package did not work (apt-get update into private package lists failed: E: The repository");
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y unzip`)).toBe(true);
    expect(server.total()).toBe(0);
    expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
    expect(await stagingLeft(sb)).toEqual([]);
    expect((await apt.calls()).some((c) => / download unzip \|/.test(c))).toBe(false);
  });

  test("an apt-get update that reaches no mirror (exit 0, only warnings): the line names apt's warning", async () => {
    // measured in debian:trixie-slim with an unreachable mirror: update exits 0, and the
    // download alone would only say "Unable to locate package unzip"; as root apt's
    // "unsandboxed" warning comes first and is not the reason
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "unreachable", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    expect(line).toContain(
      "(apt-get update into private package lists failed: W: Failed to fetch http://deb.example/debian/dists/trixie/InRelease  Could not connect",
    );
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y unzip`)).toBe(true);
    expect(server.total()).toBe(0);
    expect(await stagingLeft(sb)).toEqual([]);
    expect((await apt.calls()).some((c) => / download unzip \|/.test(c))).toBe(false);
  });

  test("the private apt-get update is bounded: a timeout ends in one line naming it", async () => {
    // a fake timeout(1) that logs its limit and reports the update as timed out (exit 124)
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "ok", download: "ok" }, realUnzip!);
    const fake = join(sb.tmp, "fakes", "timeout");
    await writeFile(
      fake,
      `#!/bin/sh
printf 'timeout %s\\n' "$*" >>'${join(sb.tmp, "fakes", "log")}'
case " $* " in *" update "*) exit 124 ;; esac
if [ "$1" = --foreground ]; then shift; fi
shift
exec "$@"
`,
      { mode: 0o755 },
    );
    const env = await onlyTools(sb, { ...apt.tools, timeout: fake });
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    expect(line).toContain("(apt-get update into private package lists failed: timed out after 120 s)");
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y unzip`)).toBe(true);
    expect((await apt.calls()).some((c) => /^timeout --foreground 120 apt-get -qq -c \S+ -o Dir::State=/.test(c))).toBe(true);
    expect(server.total()).toBe(0);
    expect(await stagingLeft(sb)).toEqual([]);
  });

  test("a private update that fails for another source but brings the distribution's lists goes on", async () => {
    // apt-get update ends with 100 when any source fails (a third-party repository), although
    // the lists of the others arrived and were verified: the lists decide, not the exit code
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "partial", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 0);
    expect(r.err).toBe("");
    expect((await status(sb, { env })).state).toBe("ready");
    expect((await apt.calls()).some((c) => / download unzip \|/.test(c))).toBe(true);
    expect(await stagingLeft(sb)).toEqual([]);
  });

  test("SIGTERM during the private apt-get update: the starter ends at once with its one line, apt-get is gone, staging is clean", async () => {
    // the package tools run in the background under the download's watch (review M2): before,
    // dash ran the trap only after the update and its line went to the update's error file
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "hang", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const live = startLive(starterCmd(sb.root, ["ensure"]), { env: { ...sb.env, ...env }, cwd: sb.cwd });
    const kids = await hangingUpdate(sb, live.pid);
    track(() => killRecorded(kids)); // a red run must not leave the fake behind

    const t0 = Date.now();
    live.kill("SIGTERM");
    const code = await live.exit(10_000);
    expect(Date.now() - t0, "the starter waited for the update").toBeLessThan(5000);
    expect(code).toBe(1);
    expect(lines(live.stderr())).toEqual(["getty-bun: stopped by a signal before Bun started"]);
    expect(kids.filter(stillRunning), "processes of the update still running").toEqual([]);
    expect(await stagingLeft(sb)).toEqual([]);
    expect(server.total()).toBe(0);
  });

  test("SIGKILL during the private apt-get update: no process of the update runs about 3 s later", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "hang", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const live = startLive(starterCmd(sb.root, ["ensure"]), { env: { ...sb.env, ...env }, cwd: sb.cwd });
    const kids = await hangingUpdate(sb, live.pid);
    track(() => killRecorded(kids));

    live.kill("SIGKILL");
    await live.exit(10_000);
    await Bun.sleep(3000);
    expect(kids.filter(stillRunning), "processes of the update still running 3 s after the starter was killed").toEqual([]);
    // the watchdog removes the killed starter's staging directory once the update has ended
    // (re-review, section 4 item 7); .installing stays for the next holder to overwrite
    expect(await stagingLeft(sb)).toEqual([]);
  });

  test("system lists that name a version the mirror no longer has: one try through private lists, then the install", async () => {
    // re-review K1: apt-get download with the system's lists ends in 404
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: true, download: "stale" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 0);
    expect(r.err).toBe("");
    expect((await status(sb, { env })).state).toBe("ready");
    const calls = (await apt.calls()).filter((c) => c.startsWith("apt-get "));
    const downloads = calls.filter((c) => / download unzip \|/.test(c));
    expect(downloads.length).toBe(2);
    expect(downloads[0]).not.toContain("Dir::State=");
    expect(downloads[1]).toContain("Dir::State=" + stagingDir(sb) + "/");
    expect(calls.filter((c) => / update \|/.test(c)).length).toBe(1);
    expect(await stagingLeft(sb)).toEqual([]);
    expect(server.archives()).toBe(1);
  });

  test("as root the command has no sudo", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, update: "fail", download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, { ...apt.tools, id: await rootId(sb) });
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    expect(line.endsWith("; install with: apt-get update && apt-get install -y unzip")).toBe(true);
    expect(line).not.toContain("sudo");
  });

  test("without apt-get and dpkg-deb: the candidates line with the command, nothing written", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const env = await onlyTools(sb, {});
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    for (const c of ["unzip", "bsdtar", "python3"]) expect(line).toContain(c);
    expect(line).toContain(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y unzip`);
    expect(server.total()).toBe(0);
    expect(await snapshot(sb.home)).toEqual([]);
  });

  test("the distribution's unzip installs Bun from staging and leaves nothing behind", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: true, download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 0);
    expect(r.err).toBe("");
    const st = await status(sb, { env });
    expect(st.state).toBe("ready");
    const receipt = await Bun.file(join(st.slot, "receipt.json")).json();
    const bin = new Uint8Array(await Bun.file(join(st.slot, "bin", "bun")).arrayBuffer());
    expect(sha256Hex(bin)).toBe(await memberSha(st.target, receipt.member));
    expect(receipt.binarySha256).toBe(sha256Hex(bin));
    // fetched in the staging directory, which is gone: no unzip anywhere in the store
    const dl = (await apt.calls()).find((c) => / download unzip \|/.test(c));
    expect(dl).toBeDefined();
    expect((await apt.calls()).some((c) => / update \|/.test(c))).toBe(false); // the system's lists were enough
    expect(dl!.split(" | ")[1]!.startsWith(stagingDir(sb) + "/")).toBe(true);
    // the check of the system's lists and the download: no binary cache, which as root would
    // go to /var/cache/apt, and TMPDIR in staging (apt writes clearsigned.message.* there, else in /tmp)
    const aptCalls = (await apt.calls()).filter((c) => c.startsWith("apt-get "));
    expect(aptCalls.some((c) => c.includes(" --print-uris "))).toBe(true);
    for (const c of aptCalls) expect(c).toContain(" -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= ");
    for (const c of aptCalls) expect(c.split(" | ")[2]!.startsWith(stagingDir(sb) + "/")).toBe(true);
    expect(await stagingLeft(sb)).toEqual([]);
    expect((await snapshot(sb.home)).filter((l) => /unzip|\.deb/.test(l))).toEqual([]);
    expect(server.archives()).toBe(1);
  });

  test("with the distribution's unzip an extra member is still refused by name", async () => {
    const archives: Record<string, Uint8Array> = {};
    for (const t of hostTargets()) {
      const m = archiveInfo(realTable, REAL_VERSION, t).member;
      const d = m.slice(0, m.lastIndexOf("/") + 1);
      const enc = new TextEncoder();
      archives[t] = writeZip([
        fileEntry(d, new Uint8Array(), 0o755),
        fileEntry(m, enc.encode("#!/bin/sh\necho not-bun\n"), 0o755),
        fileEntry(`${d}extra-member.txt`, enc.encode("x"), 0o644),
      ]);
    }
    const table = tableForArchives(REAL_VERSION, archives);
    const server = serve(Object.fromEntries(Object.entries(archives).map(([t, b]) => [archivePath(REAL_VERSION, t), b])));
    const sb = await sandbox({ mirror: server.url, table, version: REAL_VERSION });
    const apt = await aptFakes(sb, { lists: true, download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(failureLine(r)).toContain("extra-member.txt");
    expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
    expect(await stagingLeft(sb)).toEqual([]);
  });

  test("apt-get download fails: one line with its message and the command, no Bun download", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: true, download: "fail" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(r.out).toBe("");
    const line = failureLine(r);
    expect(line).toContain("the distribution's unzip package did not work (apt-get download unzip failed: E: Failed to fetch");
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y unzip`)).toBe(true);
    expect(server.total()).toBe(0);
    expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
    expect(await stagingLeft(sb)).toEqual([]);
  });

  test("a package unzip that is not Info-ZIP is not used: one line, no Bun download", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: true, download: "ok" }, await notInfoZip(sb));
    const env = await onlyTools(sb, apt.tools);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    expect(failureLine(r)).toContain("(unzip -v failed)");
    expect(server.total()).toBe(0);
    expect(await stagingLeft(sb)).toEqual([]);
  });
});

describe.skipIf(skip)(`no curl or wget on PATH, Debian-like [${STARTER}]${skip ? ` (skipped: ${why})` : ""}`, () => {
  test("with an extractor: one line with the command for curl, nothing written", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: true, download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, { ...apt.tools, unzip: realUnzip! }, ["curl", "wget"]);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    expect(line).toContain("neither curl nor wget found on PATH (BusyBox wget is not used); one is needed to install Bun into ");
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y curl`)).toBe(true);
    expect(server.total()).toBe(0);
    expect(await snapshot(sb.home)).toEqual([]);
  });

  test("a wget without --no-config (BusyBox's, Alpine's) is no fetcher: the same line", async () => {
    // BusyBox 1.37.0: "wget: unrecognized option: no-config", exit 1 (executed, alpine:3);
    // the real busybox where this machine has one, else a fake that answers the same
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    let wget = await onPath("busybox");
    if (wget === null) {
      wget = join(sb.tmp, "busybox-wget");
      await writeFile(wget, `#!/bin/sh\ncase " $* " in *" --no-config "*) echo "wget: unrecognized option: no-config" >&2; exit 1 ;; esac\nexit 0\n`, { mode: 0o755 });
    }
    const apt = await aptFakes(sb, { lists: true, download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, { ...apt.tools, unzip: realUnzip!, wget }, ["curl"]);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    expect(line).toContain("neither curl nor wget found on PATH (BusyBox wget is not used)");
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y curl`)).toBe(true);
    expect(server.total()).toBe(0);
    expect(await snapshot(sb.home)).toEqual([]);
  });

  test("without an extractor too: one command for curl and unzip, nothing fetched", async () => {
    const server = serve(await realRoutes());
    const sb = await sandbox({ mirror: server.url });
    const apt = await aptFakes(sb, { lists: false, download: "ok" }, realUnzip!);
    const env = await onlyTools(sb, apt.tools, ["curl", "wget"]);
    const r = await starter(sb, ["ensure"], { env });
    expectExit(r, 1);
    const line = failureLine(r);
    expect(line).toContain("neither curl nor wget found on PATH (BusyBox wget is not used), nor Info-ZIP unzip, bsdtar or python3");
    expect(line.endsWith(`; install with: ${sudo}apt-get update && ${sudo}apt-get install -y curl unzip`)).toBe(true);
    expect((await apt.calls()).some((c) => / (download unzip|update) \|/.test(c))).toBe(false);
    expect(await snapshot(sb.home)).toEqual([]);
  });
});
