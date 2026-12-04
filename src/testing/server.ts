// A local archive server for a test: the starter's download (`GETTY_BUN_MIRROR`) without a
// network. Copied from bootstrap/test/lib/harness.ts (ADR 0013); the raw-TCP "end" cut of
// that suite (Windows PowerShell 5.1) stays there.

export interface RequestRecord {
  readonly path: string;
  readonly method: string;
  /** The Range header as received, or null. */
  readonly range: string | null;
  status: number;
}

export interface FixtureServer {
  readonly url: string;
  readonly counts: Map<string, number>;
  /** Every request in order, with the Range header the client sent. */
  readonly requests: RequestRecord[];
  total(): number;
  count(path: string): number;
  /** Requests for any archive (".zip"). */
  archives(): number;
  /** Archive body bytes handed to clients (a cut response counts what it sent before the cut). */
  bytesServed(): number;
  /** Resolves once `n` responses have been cut (see {@link ServerOptions.cut}). */
  cutReached(n?: number): Promise<void>;
  stop(): void;
}

export interface ServerOptions {
  readonly delayMs?: number;
  /**
   * Answer `Range: bytes=N-` with 206 and the rest, and with 416 when N is the archive's
   * length or more, as a real server does (default: Range is ignored, 200, whole body).
   */
  readonly ranges?: boolean;
  /**
   * Cut the first `requests` (default 1) archive responses after `afterBytes` body bytes:
   * "stall" keeps the connection open and silent, "drop" ends the whole server with the body
   * unfinished (a later request is refused; a test that goes on starts another server). A cut
   * response announces the whole length it would have sent.
   */
  readonly cut?: { readonly afterBytes: number; readonly mode: "stall" | "drop"; readonly requests?: number };
}

/** The path of a Bun release archive on the server: `/bun-v<version>/bun-<target>.zip`. */
export const archivePath = (version: string, target: string): string => `/bun-v${version}/bun-${target}.zip`;

/** Serves `routes` (path to bytes) on a free port of 127.0.0.1. */
export function startServer(routes: Record<string, Uint8Array>, opts: ServerOptions = {}): FixtureServer {
  const counts = new Map<string, number>();
  const requests: RequestRecord[] = [];
  let served = 0;
  let cuts = 0;
  const cutWaiters: Array<{ n: number; resolve: () => void }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      counts.set(path, (counts.get(path) ?? 0) + 1);
      const range = req.headers.get("range");
      const rec: RequestRecord = { path, method: req.method, range, status: 404 };
      requests.push(rec);
      const body = routes[path];
      if (body === undefined) return new Response("not found", { status: 404 });
      if (opts.delayMs) await Bun.sleep(opts.delayMs);
      let start = 0;
      let status = 200;
      const headers: Record<string, string> = { "content-type": "application/zip" };
      const m = opts.ranges === true && range !== null ? /^bytes=(\d+)-$/.exec(range) : null;
      if (m !== null && Number(m[1]) >= body.length) {
        rec.status = 416;
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${body.length}` } });
      }
      if (m !== null) {
        start = Number(m[1]);
        status = 206;
        headers["content-range"] = `bytes ${start}-${body.length - 1}/${body.length}`;
      }
      const slice = body.subarray(start);
      headers["content-length"] = String(slice.length);
      rec.status = status;
      const cut = opts.cut;
      if (cut !== undefined && path.endsWith(".zip") && cuts < (cut.requests ?? 1)) {
        cuts++;
        const sent = slice.subarray(0, cut.afterBytes);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(sent);
            served += sent.length;
            const mine = cuts;
            for (const w of cutWaiters.filter((w) => w.n <= mine)) w.resolve();
            // drop: the server goes away with the body unfinished, which resets the connection
            if (cut.mode === "drop") setTimeout(() => server.stop(true), 50);
          },
          pull() {
            return new Promise(() => {}); // stall: nothing more, never ends; server.stop(true) closes it
          },
        });
        return new Response(stream, { status, headers });
      }
      if (path.endsWith(".zip")) served += slice.length;
      return new Response(slice as unknown as ConstructorParameters<typeof Response>[0], { status, headers });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    counts,
    requests,
    total: () => [...counts.values()].reduce((a, b) => a + b, 0),
    count: (p) => counts.get(p) ?? 0,
    archives: () => [...counts].filter(([p]) => p.endsWith(".zip")).reduce((a, [, n]) => a + n, 0),
    bytesServed: () => served,
    cutReached: (n = 1) =>
      cuts >= n ? Promise.resolve() : new Promise<void>((resolve) => cutWaiters.push({ n, resolve })),
    stop: () => server.stop(true),
  };
}
