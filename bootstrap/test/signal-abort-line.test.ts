// k88: a TERM, INT or HUP that lands while getty-bun.sh lists the archive, extracts Bun or
// runs the staging version probe must still end the install with its one line on the
// caller's stderr (bootstrap/README.md, "Signals"):
//
//   getty-bun: stopped by a signal before Bun started
//
// Regression (extract step only): the extraction ran with a stderr redirect that lasted for
// the whole step, so the trap's line went to /dev/null although exit 1 and the cleanup were
// right. Measured unfixed: dash and BusyBox lost it on TERM, INT and HUP; bash on INT only
// (under bash 5.2 the TERM and HUP extract rows pass even unfixed, so there they guard INT).
// macOS /bin/sh is bash 3.2: not run. The "list" row (redirect inside the command
// substitution) and the "probe" row (trailing redirect undone before dash runs the trap)
// never lost the line: they are guard rows, not regressions. Per row, one signal, one phase:
//   - exit 1, the line exactly once on stderr, nothing else on stderr,
//   - staging empty, no .installing, nothing published.
//
// Deterministic: the step is a fixture that says it runs (a pid file) and then blocks. For
// "list" and "extract" a fake `unzip` in front of PATH (every other call goes to the real
// one); for "probe" the archive's `bun` is a shell script that blocks on --version. The test
// signals the starter once the fixture reports in; dash defers the trap while it waits for
// its child, so the test then ends the fixture it recorded (its own pid file, never a name
// or pattern) and the trap runs. sh on POSIX only; getty-bun.ps1 has no such redirect.
//
//   GETTY_BUN_TEST_STARTER=sh bun test bootstrap/test/signal-abort-line.test.ts

import { afterEach, describe, expect, setDefaultTimeout } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  IS_WIN,
  REAL_VERSION,
  STARTER,
  archivePath,
  cleanupAll,
  exists,
  hostTargets,
  killRecorded,
  lines,
  lockFile,
  pathWithoutBun,
  pollUntil,
  procIdentity,
  publishedTargets,
  realRoutes,
  sandbox,
  stagingLeft,
  starterCmd,
  startLive,
  startServer,
  status,
  tableForArchives,
  track,
  type ProcFact,
} from "./lib/harness";
import { onPath } from "./lib/tools";
import { fileEntry, writeZip } from "./lib/zip";
import { testWhen } from "./lib/when";

setDefaultTimeout(120_000);
afterEach(cleanupAll);

const REALUNZIP = IS_WIN ? null : await onPath("unzip");
const ENABLED = STARTER === "sh" && !IS_WIN && REALUNZIP !== null;
const WHY =
  STARTER !== "sh" || IS_WIN
    ? `needs getty-bun.sh on POSIX: on Windows, and for the powershell and pwsh starters, getty-bun.ps1 runs (getty-bun.sh forwards to it under Git Bash before any install) and has no such stderr redirect (starter ${STARTER}, ${process.platform})`
    : "needs an Info-ZIP unzip on PATH for the list and extract rows (no Info-ZIP unzip on PATH)";
const LINE = "getty-bun: stopped by a signal before Bun started";

type Phase = "list" | "extract" | "probe";
const FLAG: Record<Phase, string> = { list: "-Z1", extract: "-p", probe: "" };

/** Script text that records its own pid (after exec, sleep's) in `pidFile`, then blocks. */
const blocker = (pidFile: string) => `echo $$ > '${pidFile}.tmp' && mv '${pidFile}.tmp' '${pidFile}'\nexec sleep 120\n`;

async function scenario(phase: Phase) {
  const dir = await mkdtemp(join(tmpdir(), "abr-k88-"));
  track(() => rm(dir, { recursive: true, force: true }));
  const pidFile = join(dir, "blocked.pid");

  let routes: Record<string, Uint8Array>;
  let table: ReturnType<typeof tableForArchives> | undefined;
  const pathPrefix: string[] = [];
  if (phase === "probe") {
    // every target the starter may pick: a `bun` that blocks on --version
    const archives: Record<string, Uint8Array> = {};
    for (const t of hostTargets()) {
      const script = `#!/bin/sh\ncase " $* " in *" --version "*)\n${blocker(pidFile)};; esac\n`;
      archives[t] = writeZip([fileEntry(`bun-${t}/bun`, new TextEncoder().encode(script), 0o755)]);
    }
    table = tableForArchives(REAL_VERSION, archives);
    routes = Object.fromEntries(Object.entries(archives).map(([t, b]) => [archivePath(REAL_VERSION, t), b]));
  } else {
    routes = await realRoutes();
    const fake = join(dir, "unzip");
    await writeFile(
      fake,
      `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = '${FLAG[phase]}' ]; then\n${blocker(pidFile)}  fi\ndone\nexec '${REALUNZIP}' "$@"\n`,
    );
    await chmod(fake, 0o755);
    pathPrefix.push(dir);
  }
  const server = startServer(routes);
  track(() => server.stop());
  const sb = await sandbox({ mirror: server.url, table, version: REAL_VERSION });
  const env = { ...sb.env, PATH: [...pathPrefix, sb.env.PATH ?? pathWithoutBun()].join(delimiter) };
  const target = (await status(sb)).target;
  return { sb, env, pidFile, target };
}

async function recordedBlocker(pidFile: string): Promise<ProcFact> {
  const pid = Number((await readFile(pidFile, "utf8")).trim());
  const id = procIdentity(pid);
  if (id === null) throw new Error(`the blocker ${pid} is not running`);
  return { pid, comm: "sleep", id };
}

describe(`k88: a signal during the install keeps the abort line [${STARTER}]`, () => {
  for (const phase of ["list", "extract", "probe"] as const) {
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
      testWhen(ENABLED, WHY, `${signal} while the starter is in the ${phase} step: exit 1, the line once on stderr, nothing left`, async () => {
        const { sb, env, pidFile, target } = await scenario(phase);
        const live = startLive(starterCmd(sb.root, ["ensure"]), { env, cwd: sb.cwd });
        await pollUntil(() => exists(pidFile), 60_000, `the ${phase} fixture to start (stderr ${JSON.stringify(live.stderr())})`);
        const blocked = await recordedBlocker(pidFile);
        track(() => killRecorded([blocked])); // a red run must not leave its sleep behind

        live.kill(signal);
        // dash runs the trap once its child is gone: end the one process this test recorded
        await Bun.sleep(500);
        killRecorded([blocked]);
        const code = await live.exit(30_000);
        await Bun.sleep(200); // stderr's reader is asynchronous
        const err = live.stderr();

        expect(code, `stderr ${JSON.stringify(err)}`).toBe(1);
        expect(lines(err).filter((l) => l === LINE), `stderr ${JSON.stringify(err)}`).toEqual([LINE]);
        expect(lines(err), "nothing else on stderr").toEqual([LINE]);
        expect(await stagingLeft(sb)).toEqual([]);
        expect(await exists(join(dirname(lockFile(sb, REAL_VERSION, target)), ".installing"))).toBe(false);
        expect(await publishedTargets(sb, REAL_VERSION)).toEqual([]);
      });
    }
  }
});
