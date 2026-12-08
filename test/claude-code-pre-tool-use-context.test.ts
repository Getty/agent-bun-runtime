// k84: add-context on Claude Code PreToolUse. A codec test through the encode seam, with the
// recorded pre-tool-use.bash.json input: it proves the codec, not Claude Code.
// Placement: decided as "tool-result", reused (Claude Code puts PreToolUse's additionalContext next to
// the tool result, like PostToolUse's); no interface change.
// Sources: hooks reference https://code.claude.com/docs/en/hooks fetched 2026-12-08 ("Add
// context for Claude": PreToolUse listed; several hooks' values are all delivered), and the
// repo's own citation hooks.md:2097, :2102-2114 in src/claude-code.ts. Executed on Claude Code
// 2.1.339 in -p (Linux x64, 2026-12-08, through the codec and main()): add-context alone, with
// allow and with deny; ask is source-checked only. This test itself proves the codec only.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { claudeCode } from "../src/claude-code.js";
import { codecImplementation } from "../src/codec.js";
import { main, type HookEffect } from "../src/index.js";

const implementation = codecImplementation(claudeCode);
const INPUT_PATH = join(import.meta.dir, "fixtures", "claude-code", "input", "pre-tool-use.bash.json");
const PLACEMENT = "tool-result" as const;

const encode = async (effects: readonly HookEffect[]): Promise<string> => {
  const input = (await Bun.file(INPUT_PATH).json()) as Record<string, unknown>;
  return implementation.encode(effects, implementation.decode(input, { processCwd: "/consumer" }));
};
const addContext = (text: string): HookEffect => ({ kind: "add-context", text, audience: "model", placement: PLACEMENT });
const permission = (decision: "allow" | "deny" | "ask", reason?: string): HookEffect =>
  reason === undefined ? { kind: "tool-permission", decision } : { kind: "tool-permission", decision, reason };

describe("PreToolUse add-context (k84)", () => {
  test("add-context alone: hookSpecificOutput with additionalContext and no permission decision", async () => {
    const out = await encode([addContext("config x.json is broken and was skipped")]);
    expect(out).toBe('{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"config x.json is broken and was skipped"}}\n');
    expect(JSON.parse(out).hookSpecificOutput.permissionDecision).toBeUndefined();
  });

  test.each(["allow", "ask"] as const)("add-context with %s: decision, reason, then additionalContext in one output", async (decision) => {
    const want = `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"${decision}","permissionDecisionReason":"why","additionalContext":"ctx"}}\n`;
    expect(await encode([permission(decision, "why"), addContext("ctx")])).toBe(want);
    expect(await encode([addContext("ctx"), permission(decision, "why")])).toBe(want);
  });

  test("add-context with deny: the reason goes to Claude and so does the context, one output", async () => {
    const want = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no","additionalContext":"ctx"}}\n';
    expect(await encode([permission("deny", "no"), addContext("ctx")])).toBe(want);
  });

  test("several add-context effects: the core rejects them with HOOK_EFFECT_INVALID, exit 1, nothing on stdout", async () => {
    const stdout: Uint8Array[] = [];
    const stderr: string[] = [];
    const code = await main({
      codec: claudeCode,
      handler: () => [addContext("first note"), addContext("second note")],
      stdin: new Blob([await Bun.file(INPUT_PATH).bytes()]).stream(),
      stdout: (bytes) => {
        stdout.push(bytes.slice());
      },
      stderr: (text) => {
        stderr.push(text);
      },
      env: {},
      cwd: "/consumer",
    });
    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toHaveLength(1);
    expect(stderr[0]).toStartWith("agent-bun-runtime: HOOK_EFFECT_INVALID: ");
  });
});
