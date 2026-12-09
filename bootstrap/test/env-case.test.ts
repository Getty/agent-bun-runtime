// k37: Windows environment names are case-insensitive for Bun 1.4.5, yet an inherited
// environment (set from Git Bash, MSYS or Cygwin) can hold BUN_OPTIONS and bun_options side by
// side, and a removal by one name took only the first match. getty-bun.ps1 must remove every case
// variant of the variables it cleans, and of BUN_RUNTIME_TRANSPILER_CACHE_PATH before it sets it
// to 0. Executed on the Windows test machine with the HEAD starter: BUN_OPTIONS + bun_options made a --preload
// run, and the cache variable in two cases left the entry seeing the caller's value, not 0.
//
// Asserted: with two or three case variants of BUN_OPTIONS (each a --preload of its own marker
// file) and of the cache variable in the starter's environment, the entry runs without any
// preload, no case variant of BUN_OPTIONS is left in its environment, and every case variant of
// the cache variable it sees is 0.
//
// PowerShell starters on Windows only: getty-bun.sh's names are case-sensitive on POSIX, where
// Bun reads the exact names (not applicable there).
//
//   GETTY_BUN_TEST_STARTER=powershell bun test bootstrap/test/env-case.test.ts   (or pwsh)

import { afterEach, describe, expect, setDefaultTimeout } from "bun:test";
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { IS_WIN, STARTER, cleanupAll, expectExit, install, realRoutes, sandbox, startServer, starter, track } from "./lib/harness";
import { testWhen } from "./lib/when";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const ON = IS_WIN && STARTER !== "sh";
const WHY = `needs a PowerShell starter on Windows (starter ${STARTER}, ${process.platform})`;

// the entry's own view: every environment name that matches, in any case
const ENTRY = `const seen = {};
for (const [k, v] of Object.entries(process.env)) {
  if (/^bun_options$/i.test(k)) seen.options = [...(seen.options ?? []), k + "=" + v];
  if (/^bun_runtime_transpiler_cache_path$/i.test(k)) seen.cache = [...(seen.cache ?? []), k + "=" + v];
}
process.stdout.write(JSON.stringify(seen) + "\\n");
`;

async function setup() {
  const server = startServer(await realRoutes());
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url });
  await writeFile(join(sb.root, "entries", "envcase.ts"), ENTRY);
  await install(sb);
  return sb;
}

const fwd = (p: string) => p.replaceAll("\\", "/");

describe(`k37: case variants of the cleaned variables [${STARTER}]`, () => {
  for (const variants of [["BUN_OPTIONS", "bun_options"], ["BUN_OPTIONS", "bun_options", "Bun_Options"]]) {
    testWhen(ON, WHY, `${variants.length} case variants of BUN_OPTIONS: no preload runs, none is left for the entry`, async () => {
      const sb = await setup();
      const env: Record<string, string> = {};
      const markers: string[] = [];
      for (const [i, name] of variants.entries()) {
        const marker = join(sb.tmp, `preload-ran-${i}`);
        const preload = join(sb.tmp, `preload-${i}.ts`);
        await writeFile(preload, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
        env[name] = `--preload=${fwd(preload)}`;
        markers.push(marker);
      }
      const r = await starter(sb, ["run", "entries/envcase.ts"], { env });
      expectExit(r, 0);
      expect(markers.filter((m) => existsSync(m)), `a preload ran; stderr ${JSON.stringify(r.err)}`).toEqual([]);
      expect(JSON.parse(r.out).options ?? [], r.err).toEqual([]);
    });
  }

  testWhen(ON, WHY, "case variants of BUN_RUNTIME_TRANSPILER_CACHE_PATH: the entry sees 0 only", async () => {
    const sb = await setup();
    const r = await starter(sb, ["run", "entries/envcase.ts"], {
      env: {
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: fwd(join(sb.tmp, "cache-a")),
        bun_runtime_transpiler_cache_path: fwd(join(sb.tmp, "cache-b")),
      },
    });
    expectExit(r, 0);
    const cache: string[] = JSON.parse(r.out).cache ?? [];
    expect(cache.length, r.err).toBeGreaterThan(0);
    for (const c of cache) expect(c.endsWith("=0"), `${c}; all: ${JSON.stringify(cache)}`).toBe(true);
    expect(existsSync(join(sb.tmp, "cache-a")) || existsSync(join(sb.tmp, "cache-b"))).toBe(false);
  });
});
