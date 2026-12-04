// expectHostOutput and expectHookFailure against the recorded .out files of the codecs and
// against outputs that break the host rules.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eventRule, expectHookFailure, expectHostOutput, failureExit, type Host } from "../../src/testing/index.js";

const FIXTURES = join(import.meta.dir, "..", "fixtures");
const answer = (out: string, code: number | null = 0, err = "") => ({ code, out, err });

// out file name prefix to the event it answers (claude-code/output/effects.json maps the rest)
const EVENT: Record<string, string> = {
  "session-start": "SessionStart",
  "user-prompt-submit": "UserPromptSubmit",
  "pre-tool-use": "PreToolUse",
  "post-tool-use": "PostToolUse",
  "post-tool-batch": "PostToolBatch",
  "pre-compact": "PreCompact",
  "subagent-start": "SubagentStart",
};

describe("every .out file of the repo's codecs is accepted", () => {
  for (const host of ["claude-code", "codex"] as const) {
    const dir = join(FIXTURES, host, "output");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".out"))) {
      const prefix = Object.keys(EVENT).find((p) => file.startsWith(`${p}.`));
      const events = prefix !== undefined ? [EVENT[prefix]!] : host === "claude-code" ? ["SessionStart", "PreToolUse", "CwdChanged"] : ["SessionStart"];
      test(`${host}/${file} on ${events.join(", ")}`, () => {
        const out = readFileSync(join(dir, file), "utf8");
        for (const event of events) {
          // notify-user.out is one systemMessage object whose hookSpecificOutput is absent
          expectHostOutput(host, event, answer(out));
        }
      });
    }
  }
});

describe("expectHostOutput rejects", () => {
  const reject = (host: Host, event: string, out: string, why: RegExp, code: number | null = 0) =>
    expect(() => expectHostOutput(host, event, answer(out, code))).toThrow(why);

  test("a non-zero exit", () => reject("claude-code", "SessionStart", "", /expected exit 0, got 1/, 1));
  test("CRLF output", () => {
    reject("claude-code", "SessionStart", '{"systemMessage":"a"}\r\n', /no CR/);
    reject("codex", "SessionStart", '{"systemMessage":"a"}\r\n', /no CR/);
    reject("claude-code", "PreCompact", "keep\r\n", /no CR/);
  });
  test("output without an LF, with two, or on two lines", () => {
    reject("claude-code", "SessionStart", '{"systemMessage":"a"}', /end with an LF/);
    reject("claude-code", "SessionStart", '{"systemMessage":"a"}\n\n', /exactly one LF/);
    reject("claude-code", "SessionStart", '{\n"systemMessage":"a"}\n', /exactly one LF/);
  });
  test("output that is not one JSON object", () => {
    reject("claude-code", "SessionStart", "text\n", /not JSON/);
    reject("claude-code", "SessionStart", "[1]\n", /one JSON object/);
    reject("codex", "SessionStart", '"s"\n', /one JSON object/);
  });
  test("a key besides systemMessage and hookSpecificOutput, and a wrong hookEventName", () => {
    reject("codex", "SessionStart", '{"decision":"block"}\n', /unexpected key "decision"/);
    reject("codex", "SessionStart", '{"hookSpecificOutput":{"hookEventName":"PreToolUse"}}\n', /hookEventName is "PreToolUse", expected "SessionStart"/);
  });
  test("PreCompact text that is blank or starts with a brace", () => {
    reject("claude-code", "PreCompact", " \n", /blank/);
    reject("claude-code", "PreCompact", '{"a":1}\n', /must not start with "\{"/);
  });
  test("plain text is JSON-checked on every event but Claude Code's PreCompact", () => {
    reject("claude-code", "SessionStart", "keep the file names\n", /not JSON/);
    reject("codex", "PreCompact", "keep\n", /not JSON/);
  });
});

describe("expectHookFailure", () => {
  const line = "agent-bun-runtime: HOOK_INPUT_INVALID: the input is empty\n";
  test("the exit code of each policy, one LF-terminated line, an empty stdout", () => {
    expect([failureExit("open"), failureExit("closed"), failureExit("silent")]).toEqual([1, 2, 0]);
    for (const policy of ["open", "closed", "silent"] as const) {
      expectHookFailure(answer("", failureExit(policy), line), policy, "HOOK_INPUT_INVALID");
    }
  });
  test("rejects a wrong exit code, stdout, two lines, no prefix, another error code", () => {
    expect(() => expectHookFailure(answer("", 1, line), "closed")).toThrow(/expected the failure exit 2/);
    expect(() => expectHookFailure(answer("x", 1, line), "open")).toThrow(/stdout must be empty/);
    expect(() => expectHookFailure(answer("", 1, line + line), "open")).toThrow(/exactly one/);
    expect(() => expectHookFailure(answer("", 1, "boom\n"), "open")).toThrow(/must start with/);
    expect(() => expectHookFailure(answer("", 1, line), "open", "HANDLER_FAILED")).toThrow(/expected error code HANDLER_FAILED/);
    expect(() => expectHookFailure(answer("", 1, line.trimEnd()), "open")).toThrow(/exactly one/);
  });
});

describe("eventRule", () => {
  test("placements per host and event", () => {
    expect(eventRule("claude-code", "PostToolBatch").placement).toBe("tool-batch-result");
    expect(eventRule("codex", "SubagentStart").placement).toBe("subagent-input");
    expect(eventRule("claude-code", "PreCompact").plainText).toBe(true);
    expect(eventRule("claude-code", "Stop")).toEqual({});
  });
});
