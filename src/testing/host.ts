// Host input for a test and the rules a hook's answer must follow. No `bun:test` here: a
// failed check throws an Error, so the kit loads outside a test runner too.
import { CLAUDE_CODE_GENERIC_INPUT, CLAUDE_CODE_INPUTS, CODEX_INPUTS, type JsonObject } from "./host-inputs.js";
import type { RunResult } from "./run.js";

export type Host = "claude-code" | "codex";

const TABLES: Record<Host, Readonly<Record<string, JsonObject>>> = {
  "claude-code": CLAUDE_CODE_INPUTS,
  codex: CODEX_INPUTS,
};

/** The events `hostInput` knows for `host`: Claude Code 7, Codex 5. */
export function hostEvents(host: Host): string[] {
  return Object.keys(TABLES[host]);
}

/**
 * What a hook of `host` reads on stdin for `event`, as the object. `fields` is laid over the
 * base of the event: a key replaces the base's, a key with the value `undefined` removes it.
 * `hook_event_name` is always `event`. The result is a copy: change it freely. Claude Code takes any other event name, with the
 * keys every event has (`session_id`, `transcript_path`, `cwd`; the codec decodes it
 * generically), the rest through `fields`; Codex throws for an event it has no rules for.
 */
export function hostInputObject(host: Host, event: string, fields: Record<string, unknown> = {}): JsonObject {
  const table = TABLES[host];
  const base = Object.hasOwn(table, event) ? table[event] : undefined;
  if (base === undefined && host === "codex") {
    throw new Error(`hostInput: Codex has no event ${JSON.stringify(event)} (known: ${hostEvents(host).join(", ")})`);
  }
  const merged: Record<string, unknown> = { ...(base ?? CLAUDE_CODE_GENERIC_INPUT), ...fields, hook_event_name: event };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return structuredClone(merged);
}

/**
 * {@link hostInputObject} as the text a host writes to stdin: compact JSON, and for Claude
 * Code one LF after it (`JSON.stringify` plus a line feed, fixture README "Byte conventions");
 * Codex writes none.
 */
export function hostInput(host: Host, event: string, fields: Record<string, unknown> = {}): string {
  return JSON.stringify(hostInputObject(host, event, fields)) + (host === "claude-code" ? "\n" : "");
}

interface EventRule {
  /** The placement of `add-context`, when the event takes it. */
  readonly placement?: "session-start-input" | "subagent-input" | "prompt-input" | "tool-result" | "tool-batch-result";
  /** stdout is plain text for the compaction summary, not JSON. */
  readonly plainText?: true;
  /** `tool-permission` (deny) is delivered. */
  readonly toolPermission?: true;
}

const RULES: Record<Host, Readonly<Record<string, EventRule>>> = {
  "claude-code": {
    SessionStart: { placement: "session-start-input" },
    UserPromptSubmit: { placement: "prompt-input" },
    PreToolUse: { placement: "tool-result", toolPermission: true },
    PostToolUse: { placement: "tool-result" },
    PostToolBatch: { placement: "tool-batch-result" },
    PreCompact: { plainText: true },
    CwdChanged: {},
  },
  codex: {
    SessionStart: { placement: "session-start-input" },
    SubagentStart: { placement: "subagent-input" },
    UserPromptSubmit: { placement: "prompt-input" },
    PreToolUse: { placement: "tool-result", toolPermission: true },
    PostToolUse: { placement: "tool-result" },
  },
};

/**
 * What the codec of `host` delivers for `event`; an event without rules gives `{}`. This
 * table mirrors the codecs and is held by test/testing/rules.test.ts, which drives `main()`
 * with every effect on every event and compares: a change in a codec fails there.
 */
export function eventRule(host: Host, event: string): EventRule {
  const rules = RULES[host];
  return Object.hasOwn(rules, event) ? rules[event]! : {};
}

type Answer = Pick<RunResult, "code" | "out" | "err">;

function fail(message: string, answer: Answer): never {
  throw new Error(`${message}\n  exit ${answer.code}\n  stdout: ${JSON.stringify(answer.out.slice(0, 300))}\n  stderr: ${JSON.stringify(answer.err.slice(0, 300))}`);
}

/**
 * Checks the answer of a hook that succeeded, against the rules of the host:
 *
 * - exit 0; stdout empty (no decision), or
 * - Claude Code `PreCompact`: plain text ending in an LF (its own line breaks are the
 *   handler's text), not blank, not starting with `{`, no CR; or
 * - one JSON object with exactly one LF at its end, no CR anywhere, whose keys are only
 *   `systemMessage` and `hookSpecificOutput`, and whose `hookSpecificOutput.hookEventName`
 *   is `event`.
 *
 * This proves the form the codec writes, not that the host accepts it.
 */
export function expectHostOutput(host: Host, event: string, answer: Answer): void {
  if (answer.code !== 0) fail(`expected exit 0, got ${answer.code}`, answer);
  const out = answer.out;
  if (out === "") return;
  if (!out.endsWith("\n")) fail("stdout must end with an LF", answer);
  if (host === "claude-code" && eventRule(host, event).plainText === true) {
    if (out.includes("\r")) fail("plain text stdout must contain no CR", answer);
    const trimmed = out.trim();
    if (trimmed === "") fail("plain text stdout must not be blank", answer);
    if (trimmed.startsWith("{")) fail('plain text stdout must not start with "{" (the host may read it as hook JSON)', answer);
    return;
  }
  if (out.indexOf("\n") !== out.length - 1) fail("JSON stdout must be one line ending in exactly one LF", answer);
  if (out.includes("\r")) fail("stdout must contain no CR", answer);
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch (error) {
    fail(`stdout is not JSON: ${error}`, answer);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) fail("stdout must be one JSON object", answer);
  const object = parsed as Record<string, unknown>;
  for (const key of Object.keys(object)) {
    if (key !== "systemMessage" && key !== "hookSpecificOutput") fail(`unexpected key ${JSON.stringify(key)} in stdout`, answer);
  }
  const specific = object.hookSpecificOutput;
  if (specific !== undefined) {
    if (typeof specific !== "object" || specific === null || Array.isArray(specific)) fail("hookSpecificOutput must be an object", answer);
    const name = (specific as Record<string, unknown>).hookEventName;
    if (name !== event) fail(`hookSpecificOutput.hookEventName is ${JSON.stringify(name)}, expected ${JSON.stringify(event)}`, answer);
  }
}

export type FailurePolicyName = "open" | "closed" | "silent";

/** The exit code of a failed hook for each `onFailure` policy: open 1, closed 2, silent 0. */
export const failureExit = (onFailure: FailurePolicyName): number => (onFailure === "closed" ? 2 : onFailure === "silent" ? 0 : 1);

/**
 * Checks the answer of a hook that failed: the exit code of its `onFailure`, nothing on
 * stdout, exactly one stderr line `agent-bun-runtime: <CODE>: <message>`, LF-terminated. With
 * `errorCode` that code must be the one named.
 */
export function expectHookFailure(answer: Answer, onFailure: FailurePolicyName, errorCode?: string): void {
  const want = failureExit(onFailure);
  if (answer.code !== want) fail(`expected the failure exit ${want} (onFailure ${onFailure}), got ${answer.code}`, answer);
  if (answer.out !== "") fail("stdout must be empty on failure", answer);
  const lines = answer.err.split("\n");
  if (lines.length !== 2 || lines[1] !== "") fail("stderr must be exactly one LF-terminated line", answer);
  const match = /^agent-bun-runtime: ([A-Z_]+): /.exec(lines[0]!);
  if (match === null) fail('stderr must start with "agent-bun-runtime: <CODE>: "', answer);
  if (errorCode !== undefined && match[1] !== errorCode) fail(`expected error code ${errorCode}, got ${match[1]}`, answer);
}
