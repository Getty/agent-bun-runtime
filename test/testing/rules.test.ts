// `eventRule` mirrors the codecs: here every effect the rules speak of is driven through
// `main()` with the real codec, on every event of both hosts (and on an event Claude Code's
// codec decodes generically), and the outcome is compared with the rule. A change in a codec
// that the table does not follow, or the reverse, fails here.
import { describe, expect, test } from "bun:test";
import { claudeCode } from "../../src/claude-code.js";
import { codex } from "../../src/codex.js";
import { main, type HookEffect } from "../../src/index.js";
import { eventRule, hostEvents, hostInput, type Host } from "../../src/testing/index.js";

const PLACEMENTS = ["session-start-input", "subagent-input", "prompt-input", "tool-result", "tool-batch-result"] as const;
const CODECS = { "claude-code": claudeCode, codex } as const;

async function drive(host: Host, event: string, effect: HookEffect): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main({
    codec: CODECS[host],
    handler: () => effect,
    onFailure: "open",
    stdin: new Response(hostInput(host, event)).body!,
    stdout: (bytes) => void (out += new TextDecoder().decode(bytes)),
    stderr: (line) => void (err += line),
    env: {},
    cwd: "/",
  });
  return { code, out, err };
}

const delivered = (r: { code: number; out: string }) => r.code === 0 && r.out !== "";

for (const host of ["claude-code", "codex"] as const) {
  // Codex has rules for its five events only; Claude Code's codec takes any other name generically
  const events = [...hostEvents(host), ...(host === "claude-code" ? ["Stop", "SessionEnd"] : [])];
  describe(`eventRule against the ${host} codec`, () => {
    for (const event of events) {
      const rule = eventRule(host, event);

      test(`${event}: add-context is delivered at exactly the placement the rule names (${rule.placement ?? "none"})`, async () => {
        for (const placement of PLACEMENTS) {
          const r = await drive(host, event, { kind: "add-context", text: "context", audience: "model", placement });
          expect([placement, delivered(r)]).toEqual([placement, rule.placement === placement]);
          if (!delivered(r)) expect(r.err).toContain("HOOK_EFFECT_UNSUPPORTED");
        }
      });

      test(`${event}: tool-permission deny is delivered when the rule says ${rule.toolPermission === true}`, async () => {
        const r = await drive(host, event, { kind: "tool-permission", decision: "deny", reason: "no" });
        expect(delivered(r)).toBe(rule.toolPermission === true);
        if (!delivered(r)) expect(r.err).toContain("HOOK_EFFECT_UNSUPPORTED");
      });

      test(`${event}: compaction-instructions are delivered when the rule says ${rule.plainText === true}`, async () => {
        const r = await drive(host, event, { kind: "compaction-instructions", text: "keep the file names" });
        expect(delivered(r)).toBe(rule.plainText === true);
        if (!delivered(r)) expect(r.err).toContain("HOOK_EFFECT_UNSUPPORTED");
      });
    }
  });
}
