// k93: a download from an https mirror must not follow a redirect to plain http (or ftp, ...).
// Before the change getty-bun.sh ran `curl -L` and wget with their default redirect protocols and
// getty-bun.ps1 left redirects to .NET (5.1 follows https -> http), so an https mirror could send
// the archive over the wire in clear text. The pinned SHA256 guards the bytes either way: this is
// defence in depth and privacy, and it is asserted as the refusal itself.
//
// Asserted, per fetcher (curl and wget under the sh starter; the PowerShell starter's own redirect
// loop under powershell and pwsh), with a local TLS fixture server next to the http one:
//   - https -> http, https -> relative -> http and https -> ftp are refused: exit 1, nothing on
//     stdout, exactly one stderr line matching the shared pattern, ZERO requests on the http
//     listener (a refused hop is not requested), no staging directory and no slot left;
//   - https -> https (absolute and relative Location) installs: the control that proves the
//     starter trusts the fixture certificate, so a refusal row cannot pass for a certificate error;
//   - a 404 behind an https redirect and a redirect loop fail with their own line;
//   - an http mirror that redirects to http still installs (the fixture-server tests keep working).
//
// Trust: curl gets CURL_CA_BUNDLE, wget a wrapper first on PATH that adds --ca-certificate (GnuTLS
// ignores SSL_CERT_FILE). Windows PowerShell and pwsh read the Windows certificate store: those
// rows (registered on Windows only, the PowerShell starter runs nowhere else) run only when the CI
// trusted the certificate there and names it in GETTY_BUN_TEST_TLS_CERT and GETTY_BUN_TEST_TLS_KEY
// (PEM files); otherwise they skip, naming that. Without the variables a certificate is made with openssl (SAN
// IP:127.0.0.1) in a temporary directory of its own.
//
//   GETTY_BUN_TEST_STARTER=sh|pwsh|powershell bun test bootstrap/test/redirect-https.test.ts

import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  IS_WIN,
  REAL_VERSION,
  STARTER,
  UMLAUTS,
  cleanupAll,
  expectExit,
  fixtureArchive,
  failureLine,
  publishedTargets,
  realRoutes,
  sandbox,
  stagingLeft,
  status,
  startServer,
  starter,
  track,
  type FixtureServer,
  type Sandbox,
} from "./lib/harness";
import { onPath, onlyTools } from "./lib/tools";

setDefaultTimeout(180_000);
afterEach(cleanupAll);

// the shared pattern of the three starters (the cards' contract)
const REFUSED = /^getty-bun: download of https:\/\/\S+ failed: .*redirect.*not https/;

// ---------------------------------------------------------------------------------------
// the certificate

const envCert = process.env.GETTY_BUN_TEST_TLS_CERT;
const envKey = process.env.GETTY_BUN_TEST_TLS_KEY;
const haveEnvCert = !!envCert && !!envKey;
const openssl = haveEnvCert ? null : await onPath("openssl");
const certAvailable = haveEnvCert || openssl !== null;

let certDir = "";
let certFile = "";
let keyFile = "";
let cert = "";
let key = "";

beforeAll(async () => {
  if (!certAvailable) return;
  if (haveEnvCert) {
    certFile = envCert!;
    keyFile = envKey!;
  } else {
    certDir = await realpath(await mkdtemp(join(tmpdir(), "getty-bun-tls-")));
    certFile = join(certDir, "cert.pem");
    keyFile = join(certDir, "key.pem");
    const r = Bun.spawnSync(
      [
        openssl!, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
        "-keyout", keyFile, "-out", certFile, "-days", "2", "-subj", "/CN=127.0.0.1",
        "-addext", "subjectAltName=IP:127.0.0.1",
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    if (r.exitCode !== 0) throw new Error(`openssl could not make the test certificate: ${r.stderr.toString()}`);
  }
  cert = await readFile(certFile, "utf8");
  key = await readFile(keyFile, "utf8");
});
afterAll(async () => {
  if (certDir !== "") await rm(certDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

// ---------------------------------------------------------------------------------------
// the servers

interface Seen {
  path: string;
  status: number;
  /** the Range header as received, or null */
  range: string | null;
}
interface Tls {
  url: string;
  seen: Seen[];
  stop(): void;
}

/** An https listener whose routes redirect (prefix -> Location) and serve the archives under /files. */
function startTls(files: Record<string, Uint8Array>, httpUrl: string): Tls {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert, key },
    fetch(req) {
      const path = new URL(req.url).pathname;
      const range = req.headers.get("range");
      const done = (status: number, headers: Record<string, string> = {}, body: BodyInit | null = null) => {
        seen.push({ path, status, range });
        return new Response(body, { status, headers });
      };
      const self = `https://127.0.0.1:${server.port}`;
      const m = /^\/([a-z0-9-]+)(\/.*)$/.exec(path);
      if (!m) return done(404);
      const [, route, rest] = m as unknown as [string, string, string];
      switch (route) {
        case "to-http": return done(302, { location: `${httpUrl}${rest}` });
        case "to-ftp": return done(302, { location: `ftp://127.0.0.1:1${rest}` });
        case "to-https": return done(302, { location: `${self}/files${rest}` });
        case "rel": return done(302, { location: `/files${rest}` });
        case "relpath": return done(302, { location: `../../files${rest}` }); // from /relpath/bun-v<ver>/<archive>
        case "relhttp": return done(302, { location: `/hop${rest}` });
        case "hop": return done(302, { location: `${httpUrl}${rest}` });
        case "to-404": return done(302, { location: `/missing${rest}` });
        case "loop": return done(302, { location: path });
        case "files": {
          const body = files[rest];
          if (!body) return done(404);
          const m = range ? /^bytes=(\d+)-$/.exec(range) : null;
          if (m && Number(m[1]) < body.length) {
            const from = Number(m[1]);
            return done(206, { "content-type": "application/zip", "content-range": `bytes ${from}-${body.length - 1}/${body.length}` }, body.subarray(from) as unknown as BodyInit);
          }
          return done(200, { "content-type": "application/zip" }, body as unknown as BodyInit);
        }
        default: return done(404);
      }
    },
  });
  return { url: `https://127.0.0.1:${server.port}`, seen, stop: () => server.stop(true) };
}

/** A plain http listener redirecting /r/<rest> to the real http fixture server. */
function startHttpRedirector(httpUrl: string): { url: string; seen: Seen[]; stop(): void } {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      const rest = path.replace(/^\/r/, "");
      seen.push({ path, status: 302, range: null });
      return new Response(null, { status: 302, headers: { location: `${httpUrl}${rest}` } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, seen, stop: () => server.stop(true) };
}

interface Fixture {
  http: FixtureServer; // the archives over plain http: every request is recorded
  tls: Tls;
}
async function fixture(): Promise<Fixture> {
  const routes = await realRoutes();
  const http = startServer(routes);
  track(() => http.stop());
  const files: Record<string, Uint8Array> = {};
  for (const [p, bytes] of Object.entries(routes)) files[p] = bytes;
  const tls = startTls(files, http.url);
  track(() => tls.stop());
  return { http, tls };
}

// ---------------------------------------------------------------------------------------
// the fetchers

interface Variant {
  name: string;
  /** why the rows cannot run here, or null */
  skip: string | null;
  /** the environment of a starter call: how it comes to trust the certificate */
  env(sb: Sandbox): Promise<Record<string, string | null>>;
  /** what the starter's own failure line says for a 404 and for a loop */
  lines: { notFound: RegExp; loop: RegExp };
}

const curlPath = STARTER === "sh" ? await onPath("curl") : null;
const wgetPath = STARTER === "sh" ? await onPath("wget") : null;
const unzipPath = STARTER === "sh" ? await onPath("unzip") : null;
const gnuWget =
  wgetPath !== null &&
  Bun.spawnSync([wgetPath, "--no-config", "--version"], { stdin: "ignore", stderr: "ignore" }).stdout.toString().startsWith("GNU Wget");

const noCert = "no certificate: openssl is not on PATH and GETTY_BUN_TEST_TLS_CERT/_KEY are unset";

const variants: Variant[] = [];
if (STARTER === "sh") {
  variants.push({
    name: "sh with curl",
    skip: process.platform === "win32" ? "the sh starter forwards on Windows" : curlPath === null ? "curl is not on PATH" : !certAvailable ? noCert : null,
    env: async () => ({ CURL_CA_BUNDLE: certFile, SSL_CERT_FILE: certFile }),
    lines: { notFound: /failed \(curl exit 22\)/, loop: /failed \(curl exit 47\)/ },
  });
  variants.push({
    name: "sh with wget",
    skip:
      process.platform === "win32"
        ? "the sh starter forwards on Windows"
        : !gnuWget || unzipPath === null
          ? `needs GNU wget and unzip on PATH (wget ${wgetPath}, unzip ${unzipPath})`
          : !certAvailable
            ? noCert
            : null,
    env: async (sb) => {
      // wget first on PATH, curl away: GnuTLS ignores SSL_CERT_FILE, so the wrapper names the CA.
      // The option goes last: the starter's `--no-config --version` probe still passes.
      const bin = join(sb.tmp, "wget-bin");
      await Bun.write(join(bin, ".keep"), "");
      const wrapper = join(bin, "wget");
      await writeFile(wrapper, `#!/bin/sh\nexec '${wgetPath}' "$@" --ca-certificate='${certFile}'\n`);
      await chmod(wrapper, 0o755);
      return await onlyTools(sb, { wget: wrapper, unzip: unzipPath! }, ["curl"]);
    },
    lines: { notFound: /failed \(wget exit 8\)/, loop: /more than 50 redirects/ },
  });
} else if (IS_WIN) {
  // the PowerShell starter runs on Windows only (pwsh on Linux gets as far as its own refusal)
  variants.push({
    name: `${STARTER} (PowerShell starter)`,
    skip: haveEnvCert
      ? null
      : "no trusted TLS certificate: the Windows certificate store has none for the fixture (GETTY_BUN_TEST_TLS_CERT and _KEY name a PEM pair the CI imported)",
    env: async () => ({}),
    lines: { notFound: /404/, loop: /more than 50 redirects/ },
  });
}

// ---------------------------------------------------------------------------------------
// the rows

async function ensureVia(v: Variant, base: (f: Fixture) => string) {
  const f = await fixture();
  const sb = await sandbox({ mirror: base(f) });
  const env = await v.env(sb);
  const r = await starter(sb, ["ensure"], { env });
  return { f, sb, r };
}

async function expectRefused(f: Fixture, sb: Sandbox, r: Awaited<ReturnType<typeof starter>>) {
  expectExit(r, 1);
  expect(r.out).toBe("");
  const line = failureLine(r);
  expect(line).toMatch(REFUSED);
  expect(f.http.requests.map((q) => `${q.method} ${q.path}`), "the refused hop was requested").toEqual([]);
  expect(await stagingLeft(sb)).toEqual([]);
  expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
}

for (const v of variants) {
  const skipped = v.skip !== null;
  if (skipped) console.warn(`[bootstrap-test] SKIP redirect to http from an https mirror [${v.name}]: ${v.skip}`);
  const title = `an https mirror's redirects stay on https [${v.name}]${skipped ? ` (SKIPPED: ${v.skip})` : ""}`;
  describe.skipIf(skipped)(title, () => {
    test("https -> http is refused before the http request", async () => {
      const { f, sb, r } = await ensureVia(v, (f) => `${f.tls.url}/to-http`);
      expect(f.tls.seen.length, "the https mirror was reached").toBeGreaterThan(0);
      await expectRefused(f, sb, r);
    });

    test("https -> relative -> http is refused before the http request", async () => {
      const { f, sb, r } = await ensureVia(v, (f) => `${f.tls.url}/relhttp`);
      const paths = f.tls.seen.map((s) => s.path);
      expect(paths.some((p) => p.startsWith("/relhttp/")) && paths.some((p) => p.startsWith("/hop/")), `the chain reached its last https hop: ${paths}`).toBe(true);
      await expectRefused(f, sb, r);
    });

    test("https -> ftp is refused", async () => {
      const { f, sb, r } = await ensureVia(v, (f) => `${f.tls.url}/to-ftp`);
      expect(f.tls.seen.length, "the https mirror was reached").toBeGreaterThan(0);
      await expectRefused(f, sb, r);
    });

    for (const [route, what] of [
      ["to-https", "an absolute https Location"],
      ["rel", "a path-absolute Location"],
      ["relpath", "a relative-path Location"],
    ] as const) {
      test(`${what} to https installs (the certificate is trusted)`, async () => {
        const { f, sb, r } = await ensureVia(v, (f) => `${f.tls.url}/${route}`);
        expectExit(r, 0);
        const served = f.tls.seen.filter((s) => s.path.startsWith("/files/") && s.path.endsWith(".zip") && s.status === 200);
        expect(served.length, "the archive came from the https listener").toBeGreaterThan(0);
        expect(f.http.total(), "nothing went over plain http").toBe(0);
        expect((await publishedTargets(sb, REAL_VERSION)).length).toBeGreaterThan(0);
        expect(await stagingLeft(sb)).toEqual([]);
      });
    }

    test("a 404 behind a redirect fails with the download's own line", async () => {
      const { f, sb, r } = await ensureVia(v, (f) => `${f.tls.url}/to-404`);
      expectExit(r, 1);
      expect(r.out).toBe("");
      const line = failureLine(r);
      expect(line).toMatch(/^getty-bun: download of https:\/\/\S+ failed/);
      expect(line).toMatch(v.lines.notFound);
      expect(line, "a 404 is no refused redirect").not.toMatch(/redirect.*not https/);
      expect(f.tls.seen.some((s) => s.path.startsWith("/missing/") && s.status === 404), "the redirect was followed to the 404").toBe(true);
      expect(f.http.total()).toBe(0);
      expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
    });

    test("a redirect loop ends with the fetcher's own limit", async () => {
      const { f, sb, r } = await ensureVia(v, (f) => `${f.tls.url}/loop`);
      expectExit(r, 1);
      expect(r.out).toBe("");
      const line = failureLine(r);
      expect(line).toMatch(/^getty-bun: download of https:\/\/\S+ failed/);
      expect(line).toMatch(v.lines.loop);
      expect(f.tls.seen.length, "followed more than a few hops").toBeGreaterThan(10);
      expect(f.http.total()).toBe(0);
      expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
    });

    // k93 review: a resumed download keeps asking for the rest on every hop of an https redirect
    test("a half-size .part resumes through an https redirect: both hops ask for the rest, the final one answers 206", async () => {
      const f = await fixture();
      const sb = await sandbox({ mirror: `${f.tls.url}/to-https` });
      const env = await v.env(sb);
      const target = (await status(sb, { env })).target;
      const archive = await fixtureArchive(target);
      const have = Math.floor(archive.length / 2);
      const dir = join(sb.home, "runtimes", "bun", ".downloads", REAL_VERSION, target);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `bun-${target}.zip.part`), archive.subarray(0, have));
      const r = await starter(sb, ["ensure"], { env });
      expectExit(r, 0);
      const want = `bytes=${have}-`;
      const hops = f.tls.seen.filter((s) => s.path.endsWith(`/bun-${target}.zip`));
      const first = hops.filter((s) => s.path.startsWith("/to-https/"));
      const last = hops.filter((s) => s.path.startsWith("/files/"));
      expect(first.map((s) => [s.status, s.range]), "the redirecting hop").toEqual([[302, want]]);
      expect(last.map((s) => [s.status, s.range]), "the final hop").toEqual([[206, want]]);
      expect(f.http.total()).toBe(0);
      expect((await status(sb, { env })).state).toBe("ready");
      expect(await stagingLeft(sb)).toEqual([]);
      const ran = await starter(sb, ["run", "entries/info.ts"], { env });
      expectExit(ran, 0);
      expect(JSON.parse(ran.out).version).toBe(REAL_VERSION);
    });

    // stdout belongs to the entry: curl's -w '%{url_effective}' goes to a file in staging
    test("run through an https redirect prints the entry's output and nothing else on stdout", async () => {
      const f = await fixture();
      const sb = await sandbox({ mirror: `${f.tls.url}/to-https` });
      const r = await starter(sb, ["run", "entries/emit.ts"], { env: await v.env(sb) });
      expectExit(r, 0);
      expect(f.tls.seen.some((s) => s.path.startsWith("/files/") && s.status === 200), "the archive came through the redirect").toBe(true);
      expect(r.out).toBe(UMLAUTS);
      expect(r.err).toBe("");
    });

    // an http mirror is not held to https: the fixture-server tests rely on that
    test("an http mirror that redirects to http still installs", async () => {
      const f = await fixture();
      const red = startHttpRedirector(f.http.url);
      track(() => red.stop());
      const sb = await sandbox({ mirror: `${red.url}/r` });
      const r = await starter(sb, ["ensure"], { env: await v.env(sb) });
      expectExit(r, 0);
      expect(red.seen.length, "the redirector was asked").toBeGreaterThan(0);
      expect(f.http.archives(), "the archive came over http").toBeGreaterThan(0);
      expect((await publishedTargets(sb, REAL_VERSION)).length).toBeGreaterThan(0);
    });
  });
}
