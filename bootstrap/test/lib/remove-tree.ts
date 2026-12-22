// Removing a test's temporary tree (k117). Bun 1.4.5 parses fs.rm's `maxRetries` and
// `retryDelay` and never reads them (source-checked: src/runtime/node/node_fs.rs at bun-v1.4.5,
// `rm` calls zig_delete_tree once), so the retry is here: on Windows a just-exited .exe or a
// scanner can hold a file for a moment. Bounded: 15 attempts, about 19 s of waiting; then it
// throws, naming the path, the error and what is still there. No test hooks here.
import { readdir, rm } from "node:fs/promises";

const RETRY = new Set(["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]);

export interface RemoveTreeOptions {
  remove?: (path: string) => Promise<void>;
  sleep?: (ms: number) => Promise<unknown>;
  attempts?: number;
}

export async function removeTree(path: string, o: RemoveTreeOptions = {}): Promise<void> {
  const remove = o.remove ?? ((p: string) => rm(p, { recursive: true, force: true }));
  const sleep = o.sleep ?? Bun.sleep;
  const attempts = o.attempts ?? 15;
  for (let i = 1; ; i++) {
    try {
      return await remove(path);
    } catch (e: any) {
      if (!RETRY.has(e?.code)) throw e;
      if (i < attempts) {
        await sleep(Math.min(200 * i, 2000));
        continue;
      }
      // Bun's error names only the top path, so list what is left: that names the held file
      const left = await readdir(path, { recursive: true }).then(
        (names) => names.slice(0, 20).join(", "),
        (listing) => `not listable: ${listing?.code ?? listing}`,
      );
      throw Object.assign(new Error(`cannot remove ${path} after ${attempts} attempts: ${e.message}; still there: ${left}`, { cause: e }), { code: e.code });
    }
  }
}
