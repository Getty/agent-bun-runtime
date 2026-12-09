// k85: add-context on Codex PreToolUse, at placement "tool-result". A codec test through the
// encode seam and main() with the recorded pre-tool-use.bash.json input: it proves the codec,
// not Codex. Host evidence is the codex worker's (codex-cli 0.153.4, Linux x64, 2026-12-08,
// source rust-v0.153.4): additionalContext next to deny+reason and next to allow+updatedInput
// reaches the model; schema codex-rs/hooks/src/schema.rs:244-255.
// Key order chosen here (not dictated by Codex, whose parser is order-free): the existing
// fields keep their order (permissionDecision, permissionDecisionReason | updatedInput), and
// additionalContext comes last, as in the Claude Code codec's PreToolUse output.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { codex } from "../src/codex.js";
import { codecImplementation } from "../src/codec.js";
import { AgentRuntimeError, main, type HookEffect } from "../src/index.js";

const implementation = codecImplementation(codex);
const INPUT_PATH = join(import.meta.dir, "fixtures", "codex", "input", "pre-tool-use.bash.json");
const PLACEMENTS = ["session-start-input", "subagent-input", "prompt-input"] as const;

const load = async () => (await Bun.file(INPUT_PATH).json()) as Record<string, unknown>;
const encode = async (effects: readonly HookEffect[]): Promise<string> =>
  implementation.encode(effects, implementation.decode(await load(), { processCwd: "/consumer" }));
const addContext = (text: string, placement: Extract<HookEffect, { kind: "add-context" }>["placement"] = "tool-result"): HookEffect => ({
  kind: "add-context",
  text,
  audience: "model",
  placement,
});
const deny = (reason: string): HookEffect => ({ kind: "tool-permission", decision: "deny", reason });
const toolInput = (input: Record<string, unknown>): HookEffect => ({ kind: "tool-input", input });

describe("Codex PreToolUse add-context (k85)", () => {
  test("(a) add-context alone: hookSpecificOutput with additionalContext only, one LF", async () => {
    expect(await encode([addContext("config x.json is broken")])).toBe(
      '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"config x.json is broken"}}\n',
    );
  });

  test("(b) with deny and reason: one object, decision, reason, then additionalContext, either list order", async () => {
    const want =
      '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no","additionalContext":"ctx"}}\n';
    expect(await encode([deny("no"), addContext("ctx")])).toBe(want);
    expect(await encode([addContext("ctx"), deny("no")])).toBe(want);
  });

  test("(c) with tool-input: allow, updatedInput, then additionalContext, either list order", async () => {
    const want =
      '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"nice -n 19 true"},"additionalContext":"ctx"}}\n';
    expect(await encode([toolInput({ command: "nice -n 19 true" }), addContext("ctx")])).toBe(want);
    expect(await encode([addContext("ctx"), toolInput({ command: "nice -n 19 true" })])).toBe(want);
  });

  test.each(PLACEMENTS)("(d) add-context at %s on PreToolUse stays HOOK_EFFECT_UNSUPPORTED", async (placement) => {
    const error = await encode([addContext("ctx", placement)]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentRuntimeError);
    expect((error as AgentRuntimeError).code).toBe("HOOK_EFFECT_UNSUPPORTED");
  });

  test("(e) two add-context effects through main(): HOOK_EFFECT_INVALID, exit 1, nothing on stdout", async () => {
    const stdout: Uint8Array[] = [];
    const stderr: string[] = [];
    const code = await main({
      codec: codex,
      handler: () => [addContext("first"), addContext("second")],
      stdin: new Blob([await Bun.file(INPUT_PATH).bytes()]).stream(),
      stdout: (bytes) => void stdout.push(bytes.slice()),
      stderr: (text) => void stderr.push(text),
      env: {},
      cwd: "/consumer",
    });
    expect(code).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toHaveLength(1);
    expect(stderr[0]).toStartWith("agent-bun-runtime: HOOK_EFFECT_INVALID: ");
  });
});
