// The hook objects a host writes to a hook's stdin, one valid example per event, as
// constants: the package reads none of its own files (ADR 0003), so these cannot be JSON
// files. test/testing/host-inputs.test.ts compares them with test/fixtures/**/input/*.json
// (drift) and runs each through the real codec.
//
// Evidence: the values are synthetic examples in the form of the fixtures, which are
// schema-checked or recorded (test/fixtures/*/README.md); four Claude Code fixtures were
// recorded on Claude Code 2.1.283. Valid input for a codec is not a host record: a test on
// these proves the codec and the handler, not the host.

export type JsonObject = Readonly<Record<string, unknown>>;

// The exported tables are shared by every test file of a run: frozen, so that no test can
// change what another reads. `hostInputObject` hands out copies.
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

const CC_SESSION = "6f1c2b9e-3d4a-4c5b-8e7f-0a1b2c3d4e5f";
const CC_PROMPT = "9d2e4f60-7a1b-4c3d-9e8f-1a2b3c4d5e6f";
const CC_COMMON = {
  session_id: CC_SESSION,
  transcript_path: `/home/dev/.claude/projects/-home-dev-project/${CC_SESSION}.jsonl`,
  cwd: "/home/dev/project",
} as const;

/** Claude Code: the seven events with rules in the codec. */
export const CLAUDE_CODE_INPUTS = deepFreeze({
  SessionStart: { ...CC_COMMON, hook_event_name: "SessionStart", source: "startup", model: "claude-opus-5" },
  UserPromptSubmit: {
    ...CC_COMMON,
    scratchpad_dir: `/tmp/claude-1000/-home-dev-project/${CC_SESSION}/scratchpad`,
    prompt_id: CC_PROMPT,
    permission_mode: "default",
    hook_event_name: "UserPromptSubmit",
    prompt: "Write a function to calculate the factorial of a number",
  },
  PreToolUse: {
    ...CC_COMMON,
    prompt_id: CC_PROMPT,
    permission_mode: "default",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "pwd" },
    tool_use_id: "toolu_01BASH00000000000000000B",
  },
  PostToolUse: {
    ...CC_COMMON,
    prompt_id: CC_PROMPT,
    permission_mode: "default",
    hook_event_name: "PostToolUse",
    tool_name: "Write",
    tool_input: { file_path: "/home/dev/project/file.txt", content: "file content" },
    tool_response: { filePath: "/home/dev/project/file.txt", type: "create" },
    tool_use_id: "toolu_01WRITE00000000000000000",
    duration_ms: 12,
  },
  PostToolBatch: {
    ...CC_COMMON,
    prompt_id: CC_PROMPT,
    permission_mode: "default",
    effort: { level: "high" },
    hook_event_name: "PostToolBatch",
    tool_calls: [
      {
        tool_name: "Read",
        tool_input: { file_path: "/home/dev/project/a.txt" },
        tool_use_id: "toolu_01READ00000000000000000A",
        tool_response: "1\tline one\n2\tline two",
      },
      {
        tool_name: "Bash",
        tool_input: { command: "ls" },
        tool_use_id: "toolu_01BASH00000000000000000B",
        tool_response: "a.txt\nb.txt",
      },
    ],
  },
  PreCompact: {
    ...CC_COMMON,
    prompt_id: CC_PROMPT,
    hook_event_name: "PreCompact",
    trigger: "manual",
    custom_instructions: "keep the file names",
  },
  CwdChanged: {
    ...CC_COMMON,
    cwd: "/home/dev/project/src",
    prompt_id: CC_PROMPT,
    hook_event_name: "CwdChanged",
    old_cwd: "/home/dev/project",
    new_cwd: "/home/dev/project/src",
  },
} as const satisfies Record<string, JsonObject>);

/**
 * Claude Code: the base of any other event name (the codec decodes it generically). The keys
 * every Claude Code event carries (`session_id`, `transcript_path`, `cwd`, `hook_event_name`)
 * and no more: what another event adds, such as `Stop`'s `stop_hook_active`, is for `fields`.
 */
export const CLAUDE_CODE_GENERIC_INPUT: JsonObject = deepFreeze({
  ...CC_COMMON,
  hook_event_name: "Stop",
});

const CX_SESSION = "01a213aa-3839-7c52-9e1b-4f6a2d8c03b7";
const CX_TURN = "01a213c4-0f27-7e31-b6d8-29c4f0a1e5b3";
const CX_COMMON = {
  transcript_path: `/home/dev/.codex/sessions/2026/11/25/rollout-2026-11-25T17-04-12-${CX_SESSION}.jsonl`,
  cwd: "/home/dev/src/example-project",
} as const;

/** Codex: the five events the codec has rules for. */
export const CODEX_INPUTS = deepFreeze({
  SessionStart: {
    session_id: CX_SESSION,
    ...CX_COMMON,
    hook_event_name: "SessionStart",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    source: "startup",
  },
  SubagentStart: {
    session_id: CX_SESSION,
    turn_id: "01a213ba-86b1-7d8e-9c02-5ab4e71f3d60",
    transcript_path:
      "/home/dev/.codex/sessions/2026/11/25/rollout-2026-11-25T17-22-01-01a213ba-86ac-7b29-8f40-1e5d7a3c62d9.jsonl",
    cwd: CX_COMMON.cwd,
    hook_event_name: "SubagentStart",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    agent_id: "01a213ba-86ac-7b29-8f40-1e5d7a3c62d9",
    agent_type: "reviewer",
  },
  UserPromptSubmit: {
    session_id: CX_SESSION,
    turn_id: CX_TURN,
    ...CX_COMMON,
    hook_event_name: "UserPromptSubmit",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    prompt: "Run the tests and fix what fails.",
  },
  PreToolUse: {
    session_id: CX_SESSION,
    turn_id: CX_TURN,
    ...CX_COMMON,
    hook_event_name: "PreToolUse",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    tool_name: "Bash",
    tool_input: { command: "bun test ./test/" },
    tool_use_id: "call_7Zq2Lk9mB4vXr1Tn8sYw3dEa",
  },
  PostToolUse: {
    session_id: CX_SESSION,
    turn_id: CX_TURN,
    ...CX_COMMON,
    hook_event_name: "PostToolUse",
    model: "gpt-6.2-sol",
    permission_mode: "default",
    tool_name: "Bash",
    tool_input: { command: "bun test ./test/" },
    tool_response: "bun test v1.4.5\n\n 212 pass\n 0 fail\nRan 212 tests across 9 files.\n",
    tool_use_id: "call_7Zq2Lk9mB4vXr1Tn8sYw3dEa",
  },
} as const satisfies Record<string, JsonObject>);
