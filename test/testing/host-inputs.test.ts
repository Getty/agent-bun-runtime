// The embedded host inputs of the kit (src/testing/host-inputs.ts): no drift from the fixture
// files under test/fixtures, valid for the real codec, and `hostInput` semantics. These prove
// the codec accepts them, not that a host writes them (evidence: test/fixtures/*/README.md).
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../../src/index.js";
import { claudeCode } from "../../src/claude-code.js";
import { codex } from "../../src/codex.js";
import { CLAUDE_CODE_GENERIC_INPUT, CLAUDE_CODE_INPUTS, CODEX_INPUTS, hostEvents, hostInput, hostInputObject, type Host } from "../../src/testing/index.js";

const FIXTURES = join(import.meta.dir, "..", "fixtures");
const type = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

function fixtures(host: Host): Array<{ name: string; json: Record<string, unknown> }> {
  const dir = join(FIXTURES, host, "input");
  const names = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const generic = host === "claude-code" ? readdirSync(join(FIXTURES, host, "generic")).map((f) => join("..", "generic", f)) : [];
  return [...names, ...generic].map((name) => ({ name, json: JSON.parse(readFileSync(join(dir, name), "utf8")) }));
}

describe("the embedded inputs against the fixture files", () => {
  for (const host of ["claude-code", "codex"] as const) {
    const all = fixtures(host);
    test(`${host}: every event of the fixtures has a base, and every base event a fixture`, () => {
      const fixtureEvents = new Set(all.filter((f) => !f.name.includes("generic")).map((f) => f.json.hook_event_name as string));
      expect([...fixtureEvents].sort()).toEqual(hostEvents(host).sort());
    });

    for (const event of hostEvents(host)) {
      test(`${host} ${event}: the base has the keys every fixture has, no key none has, and their JSON types`, () => {
        const mine = hostInputObject(host, event);
        const theirs = all.filter((f) => f.json.hook_event_name === event).map((f) => f.json);
        expect(theirs.length).toBeGreaterThan(0);
        const union = new Set(theirs.flatMap((j) => Object.keys(j)));
        const required = [...union].filter((k) => theirs.every((j) => k in j));
        for (const key of required) expect(Object.keys(mine)).toContain(key);
        for (const key of Object.keys(mine)) {
          expect(union.has(key)).toBe(true);
          const seen = theirs.filter((j) => key in j && j[key] !== null && mine[key] !== null).map((j) => type(j[key]));
          if (seen.length > 0) expect(seen).toContain(type(mine[key]));
        }
      });
    }
  }

  test("a base equal to a fixture, byte for byte after parsing, where one was written for it", () => {
    const equal = (host: Host, event: string, file: string) =>
      expect(hostInputObject(host, event)).toEqual(JSON.parse(readFileSync(join(FIXTURES, host, "input", file), "utf8")));
    equal("claude-code", "SessionStart", "session-start.startup.json");
    equal("claude-code", "UserPromptSubmit", "user-prompt-submit.json");
    equal("claude-code", "PostToolUse", "post-tool-use.write.json");
    equal("claude-code", "PostToolBatch", "post-tool-batch.json");
    equal("claude-code", "PreCompact", "pre-compact.manual.json");
    equal("claude-code", "CwdChanged", "cwd-changed.json");
    equal("codex", "SessionStart", "session-start.startup.json");
    equal("codex", "SubagentStart", "subagent-start.json");
    equal("codex", "UserPromptSubmit", "user-prompt-submit.json");
    equal("codex", "PreToolUse", "pre-tool-use.bash.json");
    equal("codex", "PostToolUse", "post-tool-use.bash.json");
  });

  test("the generic Claude Code base has the keys every Claude Code fixture has, and no more", () => {
    const all = fixtures("claude-code").map((f) => f.json);
    const common = Object.keys(all[0]!).filter((key) => all.every((j) => key in j));
    expect(Object.keys(CLAUDE_CODE_GENERIC_INPUT).sort()).toEqual(common.sort());
    expect(common.sort()).toEqual(["cwd", "hook_event_name", "session_id", "transcript_path"]);
    const stop = JSON.parse(readFileSync(join(FIXTURES, "claude-code", "generic", "stop.json"), "utf8"));
    for (const key of common) if (key !== "hook_event_name") expect(CLAUDE_CODE_GENERIC_INPUT[key]).toEqual(stop[key]);
  });

  test("the exported tables are frozen, to the depth of their values", () => {
    for (const table of [CLAUDE_CODE_INPUTS, CODEX_INPUTS]) {
      expect(Object.isFrozen(table)).toBe(true);
      for (const input of Object.values(table)) {
        expect(Object.isFrozen(input)).toBe(true);
        expect(() => void ((input as Record<string, unknown>).session_id = "changed")).toThrow();
      }
    }
    expect(Object.isFrozen(CLAUDE_CODE_GENERIC_INPUT)).toBe(true);
    expect(Object.isFrozen((CLAUDE_CODE_INPUTS.PostToolBatch.tool_calls[0] as { tool_input: object }).tool_input)).toBe(true);
    expect(Object.isFrozen(CLAUDE_CODE_INPUTS.PostToolBatch.tool_calls)).toBe(true);
    expect(Object.isFrozen(CODEX_INPUTS.PreToolUse.tool_input)).toBe(true);
    // the copies are not frozen
    expect(Object.isFrozen(hostInputObject("codex", "PreToolUse"))).toBe(false);
  });
});

describe("each input through the real codec", () => {
  const codecs = { "claude-code": claudeCode, codex } as const;
  for (const host of ["claude-code", "codex"] as const) {
    for (const event of [...hostEvents(host), ...(host === "claude-code" ? ["Stop", "SessionEnd"] : [])]) {
      test(`${host} ${event}: decoded, the handler sees the event`, async () => {
        let seen: string | undefined;
        const errors: string[] = [];
        const code = await main({
          codec: codecs[host],
          handler: ({ invocation }) => {
            seen = invocation.event.nativeName;
            return { kind: "no-decision" };
          },
          stdin: new Response(hostInput(host, event)).body!,
          stdout: () => {},
          stderr: (line) => void errors.push(line),
          env: {},
          cwd: "/",
        });
        expect({ code, errors, seen }).toEqual({ code: 0, errors: [], seen: event });
      });
    }
  }
});

describe("hostInput", () => {
  test("Claude Code's text ends in one LF, as it writes to stdin; Codex's has none", () => {
    for (const event of hostEvents("claude-code")) {
      const text = hostInput("claude-code", event);
      expect(text.endsWith("}\n")).toBe(true);
      expect(text.indexOf("\n")).toBe(text.length - 1);
    }
    for (const event of hostEvents("codex")) expect(hostInput("codex", event).endsWith("}")).toBe(true);
    expect(JSON.parse(hostInput("claude-code", "Stop"))).toEqual(hostInputObject("claude-code", "Stop"));
  });

  test("compact JSON, the event name always the given one", () => {
    const text = hostInput("claude-code", "SessionStart");
    expect(text.trimEnd()).not.toContain("\n");
    expect(JSON.parse(text).hook_event_name).toBe("SessionStart");
    expect(JSON.parse(hostInput("claude-code", "SessionStart", { hook_event_name: "Other" })).hook_event_name).toBe("SessionStart");
  });

  test("fields replace the base's keys, add new ones, and undefined removes", () => {
    const o = hostInputObject("claude-code", "SessionStart", { source: "resume", context_tokens: 5, model: undefined });
    expect(o).toMatchObject({ source: "resume", context_tokens: 5 });
    expect("model" in o).toBe(false);
  });

  test("an input is a fresh object each time", () => {
    const a = hostInputObject("codex", "PreToolUse") as { tool_input: { command: string } };
    a.tool_input.command = "changed";
    expect((hostInputObject("codex", "PreToolUse") as { tool_input: { command: string } }).tool_input.command).toBe("bun test ./test/");
  });

  test("Claude Code takes any event name, with the common keys only; Codex only its five", () => {
    expect(JSON.parse(hostInput("claude-code", "InstructionsLoaded"))).toMatchObject({ hook_event_name: "InstructionsLoaded", session_id: expect.any(String) });
    expect(Object.keys(hostInputObject("claude-code", "Stop")).sort()).toEqual(["cwd", "hook_event_name", "session_id", "transcript_path"]);
    expect(hostInputObject("claude-code", "Stop", { stop_hook_active: true })).toMatchObject({ stop_hook_active: true });
    expect(() => hostInput("codex", "PreCompact")).toThrow(/Codex has no event "PreCompact"/);
    expect(hostEvents("claude-code")).toHaveLength(7);
    expect(hostEvents("codex")).toHaveLength(5);
  });
});
