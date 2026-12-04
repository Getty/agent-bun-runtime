// A sample consumer of the test kit: `options(argv)` is what its entry passes to main(), kept
// apart from the start (hook.ts), as the conformance suite's in-process mode needs. Not a
// plugin; the tests in test/testing/ run the conformance suite against it. argv is
// [host, event], the hook command's arguments after the entry.
import { claudeCode } from "../../../src/claude-code.js";
import { codex } from "../../../src/codex.js";
import { main, type FailurePolicy, type HookEffect, type MainOptions } from "../../../src/index.js";

export const EVENTS = {
  "claude-code": ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostToolBatch", "PreCompact", "CwdChanged", "Stop"],
  codex: ["SessionStart", "SubagentStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"],
} as const;

const PLACEMENT: Readonly<Record<string, "session-start-input" | "subagent-input" | "prompt-input" | "tool-result" | "tool-batch-result">> = {
  SessionStart: "session-start-input",
  SubagentStart: "subagent-input",
  UserPromptSubmit: "prompt-input",
  PostToolUse: "tool-result",
  PostToolBatch: "tool-batch-result",
};

/** The handler: context where the event has a placement, compaction text on PreCompact, no decision otherwise. */
export function handle(event: string | undefined): HookEffect {
  if (event === "PreCompact") return { kind: "compaction-instructions", text: "keep the file names" };
  const placement = event === undefined ? undefined : PLACEMENT[event];
  if (placement !== undefined) return { kind: "add-context", text: "Grüße from the sample consumer", audience: "model", placement };
  return { kind: "no-decision" };
}

export interface Settings {
  readonly onFailure?: FailurePolicy;
  readonly maxInputBytes?: number;
  /** The handler throws on every event (a hook that fails silently under onFailure "silent"). */
  readonly throws?: boolean;
}

/** main() options for argv, or null when argv names a host this entry does not serve. */
export function options(argv: readonly string[], settings: Settings = {}): MainOptions | null {
  const [host, event] = argv;
  if (host !== "claude-code" && host !== "codex") return null;
  return {
    codec: host === "codex" ? codex : claudeCode,
    handler: () => {
      if (settings.throws === true) throw new Error("sample consumer: the handler throws");
      return handle(event);
    },
    onFailure: settings.onFailure ?? "silent",
    maxInputBytes: settings.maxInputBytes ?? 64 * 1024,
  };
}

/** What hook.ts runs. */
export async function start(argv: readonly string[], settings?: Settings): Promise<number> {
  const opts = options(argv, settings);
  if (opts === null) {
    process.stderr.write(`sample consumer: unknown host ${JSON.stringify(argv[0])}\n`);
    return 1;
  }
  return main(opts);
}
