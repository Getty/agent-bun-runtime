// k16: under PowerShell Constrained Language Mode (AppLocker / WDAC script enforcement) the
// starter's .NET calls are refused, so it cannot run. Wanted: when
// `$ExecutionContext.SessionState.LanguageMode` is not FullLanguage, run, status and ensure exit 1
// at once with a `getty-bun:` message that names the language mode (on 5.1 under CLM every stderr
// API is refused except Write-Error, so there the message is a decorated block; on 7 one line),
// nothing on stdout and no Bun started. Today the starter's own catch fails on
// "Cannot invoke method ... core types".
//
// Stand-in (no WDAC host needed): a FullLanguage session switches itself to ConstrainedLanguage,
// which is a settable property, and then calls the starter. A real WDAC-enforced host stays a
// windows-developer card. Windows only; other hosts skip with the reason in the name.
//
//   GETTY_BUN_TEST_STARTER=powershell bun test bootstrap/test/constrained-language.test.ts
//   GETTY_BUN_TEST_STARTER=pwsh       bun test bootstrap/test/constrained-language.test.ts

import { afterEach, describe, expect, setDefaultTimeout } from "bun:test";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { IS_WIN, STARTER, cleanupAll, plantSlot, run, sandbox, startServer, track } from "./lib/harness";
import { testWhen } from "./lib/when";

setDefaultTimeout(300_000);
afterEach(cleanupAll);

const SKIP = !IS_WIN ? "Constrained Language Mode is a PowerShell-on-Windows policy" : STARTER === "sh" ? "starter sh, not PowerShell" : null;

describe(`k16: Constrained Language Mode [${STARTER}]`, () => {
  for (const planted of [true, false]) for (const args of [["run", "entries/info.ts"], ["status"], ["ensure"]]) {
    testWhen(SKIP === null, SKIP ?? "", `${args[0]} (${planted ? "planted slot" : "empty GETTY_HOME"}) in a ConstrainedLanguage session exits 1 with a getty-bun line naming the language mode`, async () => {
      const server = startServer({});
      track(() => server.stop());
      const sb = await sandbox({ mirror: server.url });
      // a ready slot: without the guard run would start its Bun and status would print JSON
      if (planted) await plantSlot(sb, "windows-x64");
      const ps1 = join(sb.root, "bootstrap", "getty-bun.ps1");
      const script = `$ExecutionContext.SessionState.LanguageMode = 'ConstrainedLanguage'; & '${ps1}' ${args.join(" ")}; exit $LASTEXITCODE`;
      const r = await run([STARTER, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
        env: sb.env,
        cwd: sb.cwd,
        timeoutMs: 120_000,
      });
      expect(r.timedOut).toBe(false);
      expect(r.code, `stderr ${JSON.stringify(r.err)}`).toBe(1);
      // 5.1 wraps its error block at the console width, mid-word too: match on the text without whitespace
      const flat = r.err.replace(/\s+/g, "");
      expect(flat, `stderr ${JSON.stringify(r.err)}`).toContain("getty-bun:");
      expect(flat, "the message does not name the language mode").toMatch(/languagemode/i);
      expect(flat).not.toContain("coretypes");
      expect(r.out, "stdout is not empty").toBe("");
      expect(server.total(), "a request was made").toBe(0);
      // no side effect before the refused call: no .locks, .staging, .installing, .downloads in an empty home
      if (!planted) expect(existsSync(sb.home) ? await readdir(sb.home, { recursive: true }) : [], "GETTY_HOME gained entries").toEqual([]);
    });
  }
});
