# agent-bun-runtime

Getty's Bun runtime for agent plugins, `getty-bun` for short
([ADR 0008](docs/adr/0008-repository-and-package-name.md)).

- **Bootstrap** (`bootstrap/`): two small starters, `getty-bun.sh` (POSIX `sh`, Linux
  and macOS) and `getty-bun.ps1` (Windows PowerShell 5.1 and PowerShell 7), that put one
  exact, checksum-verified Bun into `~/.getty/runtimes/bun/<version>/<target>/` and run a
  plugin's TypeScript with it. No Bun or Node needed beforehand; to unpack Bun,
  `getty-bun.sh` takes the first of Info-ZIP `unzip`, `bsdtar` and `python3` it finds,
  and from 0.3.1, with none of them, Info-ZIP `unzip` from the distribution's own package,
  fetched for the install only (Debian and Ubuntu; Fedora and the RHEL family not as root).
  Delivered to plugins as the skilletor template `getty-bun-install` (`skills/`, below).
- **`@getty/agent-bun-runtime`**: the SDK Getty plugins run on under that Bun: a hook
  `main()` with context, typed errors and effects, and the codecs for Codex and Claude
  Code. A codec for Hermes is planned.
- **Consumer skills** (`skills/`): `getty-bun` (working with the runtime),
  `getty-bun-integration` (building a plugin on it: the contract and the SDK) and
  `getty-bun-install` (the template that renders the pinned starters for a plugin).
  A plugin installs them with skilletor, pinned to the release tag:

  ```json
  {
    "sources": {
      "agent-bun-runtime": {
        "git": "https://github.com/Getty/agent-bun-runtime",
        "ref": "v0.3.2",
        "path": "skills"
      }
    },
    "install": {
      "skills": [
        "getty-bun@agent-bun-runtime",
        "getty-bun-integration@agent-bun-runtime",
        "getty-bun-install@agent-bun-runtime"
      ]
    },
    "vars": { "bun_version": "1.4.5" }
  }
  ```

  `"path": "skills"` keeps the source to that directory, so the team's own skills under
  `.claude/` are not offered. The template has no default `bun_version`: a plugin pins it.

Status: phase 1 (the starters) is merged into `main` at `262bc95` (PR 1), phase 2 (the
SDK core and the Codex codec) at `0bc8218` (PR 2). Phase 2b (the Claude Code codec, the
consumer skills, release preparation for 0.1.0,
[ADR 0009](docs/adr/0009-first-release-claude-code-and-consumer-skills.md)) is merged
into `main` at `4f9c556` (PR 3), the last fixes before the release at `b577af7` (PR 4).
Released: 0.1.0, tag `v0.1.0`, on npm as `@getty/agent-bun-runtime`; the release steps
are in [docs/release-0.1.0.md](docs/release-0.1.0.md). 0.1.1 added the publish workflow.
Released: 0.2.0 (macOS, `run-ready`, `run-mcp`, the `.cmd` polyglot for Claude Code on
Windows, [ADR 0010](docs/adr/0010-claude-code-on-windows-cmd-polyglot.md),
[ADR 0011](docs/adr/0011-release-0.2.0-interface.md)), tag `v0.2.0`, on npm; the release
steps are in [docs/release-0.2.0.md](docs/release-0.2.0.md). Released: 0.2.1 (the Claude
Code effects `compaction-instructions` and `tool-batch-result`,
[ADR 0012](docs/adr/0012-release-0.2.1-compaction-and-tool-batch.md); release steps in
[docs/release-0.2.1.md](docs/release-0.2.1.md)) and 0.2.2 (`maxInputBytes: Infinity`),
tags `v0.2.1` and `v0.2.2`, on npm. Released: 0.3.0 (the exports
`@getty/agent-bun-runtime/testing` and `@getty/agent-bun-runtime/config`,
[ADR 0013](docs/adr/0013-test-kit-in-the-sdk.md) and
[ADR 0015](docs/adr/0015-yaml-and-requirements-in-the-runtime.md); the starters keep the
user's environment for `restoreUserEnv()`,
[ADR 0014](docs/adr/0014-starter-keeps-the-user-environment.md); `getty-bun.sh` no longer
needs Info-ZIP `unzip`), tag `v0.3.0`, on npm under `latest`, after the release
candidates 0.3.0-rc.1 and 0.3.0-rc.2 under `next`
([docs/release-0.3.0-rc.1.md](docs/release-0.3.0-rc.1.md)). Released: 0.3.1 (only
`getty-bun.sh` changes: with no extractor on `PATH` it fetches Info-ZIP `unzip` from the
distribution's own package into the install's staging directory, signature-checked and
needing no root; else its one failure line ends with the package command;
every install ends by its start plus the lock wait plus 270 s,
[ADR 0016](docs/adr/0016-distribution-unzip-fallback.md)), tag `v0.3.1`, on npm under
`latest`. Released: 0.3.2 (the exports `@getty/agent-bun-runtime/upgrade` and
`@getty/agent-bun-runtime/upgrade-cli`, the daily upgrade of Claude Code, its plugins and
skilletor, [docs/upgrade.md](docs/upgrade.md); the starters do not change), tag
`v0.3.2`, on npm under `latest`. Plan and phases:
[docs/plan.md](docs/plan.md).

## The SDK: `@getty/agent-bun-runtime`

ESM plus type declarations in `dist/`, compiled from `src/` by `tsc`. It runs on Bun only
and has no runtime dependencies. Consumers bundle it into their entry (`bun build
--target=bun`, [ADR 0003](docs/adr/0003-bundled-entry.md)): it has no dynamic imports, does
not read its own package files, and importing it does nothing by itself.

### Public API

Seven exports: the package root, `@getty/agent-bun-runtime/codex` with the Codex codec
`codex: HookCodec` ([below](#the-codex-codec)), `@getty/agent-bun-runtime/claude-code`
with the Claude Code codec `claudeCode: HookCodec` ([below](#the-claude-code-codec)), and
`@getty/agent-bun-runtime/testing`, the test kit for consumers' test files
([below](#testing-a-hook-gettyagent-bun-runtimetesting)), and
`@getty/agent-bun-runtime/config`, YAML on `Bun.YAML` and the `requires:` block
([below](#configuration-yaml-and-requirements-gettyagent-bun-runtimeconfig)), and from
0.3.2 `@getty/agent-bun-runtime/upgrade` and `@getty/agent-bun-runtime/upgrade-cli`, the
daily upgrade ([docs/upgrade.md](docs/upgrade.md)). The root:

```ts
// values
main(options: MainOptions): Promise<number>
restoreUserEnv(env: Env): Record<string, string>   // from 0.3.0, below
class AgentRuntimeError extends Error { readonly code: ErrorCode; readonly stage: ErrorStage }
DEFAULT_MAX_INPUT_BYTES = 1048576

// types
interface MainOptions {
  codec: HookCodec;
  handler: HookHandler;
  stdin?: ReadableStream<Uint8Array>;   // default Bun.stdin.stream()
  stdout?: OutputWriter;                // default the real stdout
  stderr?: (text: string) => unknown;   // default the real stderr
  env?: Env;                            // default process.env, read when main() runs
  cwd?: string;                         // default process.cwd(), read when main() runs
  maxInputBytes?: number;               // default DEFAULT_MAX_INPUT_BYTES; Infinity: no bound
  onFailure?: FailurePolicy;            // default "open"
}
type FailurePolicy = "open" | "closed" | "silent";
type HookHandler = (context: HookContext) =>
  HookEffect | readonly HookEffect[] | Promise<HookEffect | readonly HookEffect[]>;
interface HookContext { invocation: HookInvocation; env: Env }
type HookEffect = NoDecisionEffect | AddContextEffect | ToolPermissionEffect
  | ToolInputEffect | NotifyUserEffect | CompactionInstructionsEffect;
interface NoDecisionEffect { kind: "no-decision" }
interface AddContextEffect {
  kind: "add-context"; text: string; audience: "model"; placement: ContextPlacement;
}
type ContextPlacement = "session-start-input" | "subagent-input" | "prompt-input"
  | "tool-result" | "tool-batch-result";
interface ToolPermissionEffect {
  kind: "tool-permission"; decision: "allow" | "deny" | "ask"; reason?: string;
}
interface ToolInputEffect { kind: "tool-input"; input: Readonly<Record<string, unknown>> }
interface NotifyUserEffect { kind: "notify-user"; text: string }
interface CompactionInstructionsEffect { kind: "compaction-instructions"; text: string }
class HookCodec { readonly host: HostKind }   // opaque: no constructor, not implementable
interface HookInvocation {
  envelopeVersion: 1;
  host: { kind: HostKind; surface: HostSurface };   // "codex" | "claude-code", "command-hook"
  event: { nativeName: string };
  location: { processCwd: string; hostWorkingDirectory?: string };
  identity: { hostSessionId?: string; hostTurnId?: string };
  tool?: { name: string; input: unknown };          // PreToolUse, PostToolUse; from the codec
  native: { input: Readonly<Record<string, unknown>> };
}
type Env = Readonly<Record<string, string | undefined>>;
type OutputWriter = (bytes: Uint8Array) => unknown;
type ErrorCode = "HOOK_INPUT_INVALID" | "HOOK_EFFECT_INVALID" | "HOOK_EFFECT_UNSUPPORTED"
  | "HANDLER_FAILED" | "OUTPUT_FAILED" | "INTERNAL_ERROR" | "CONFIG_INVALID" | "CONFIG_UNREADABLE";
type ErrorStage = "input" | "decode" | "handler" | "effect" | "encode" | "output" | "config";
```

All fields are `readonly`. The invocation is frozen; a field the host did not send is
absent, never filled with a default; event-specific host fields stay in `native.input`.
`envelopeVersion` versions this shape; `gettyBun.contractVersion` in a consumer's
`package.json` is the integration contract's version
([ADR 0009](docs/adr/0009-first-release-claude-code-and-consumer-skills.md)).

- **Codecs.** A codec translates one host's protocol. `HookCodec` is a class with a
  `#private` field and a private constructor: the type is nominal, so a plugin passes one
  of this package's codecs to `main()` but cannot implement one, and the codec's inside
  can change without a major release. `main()` also checks at run time: anything else is
  `INTERNAL_ERROR`. The host is never guessed from the environment; an entry serving two
  hosts takes the codec from its own argument.
- **Effects.** A handler returns one effect or a list of effects, which the codec
  delivers as one output. A list is non-empty, has at most one effect of each kind, and
  `no-decision` only alone; anything else is `HOOK_EFFECT_INVALID`. `tool-permission`
  (`reason` required for `deny`, a non-empty string when present) and `tool-input` (a
  plain JSON object that replaces the tool's input and grants nothing) are for
  `PreToolUse`; the core accepts them together, and the codec decides whether its host
  can carry both. `notify-user` shows a non-empty `text` to the user, not the model.
  `compaction-instructions` (from 0.2.1) hands a non-empty `text` to the host's context
  compaction, for the summary; Claude Code takes it on `PreCompact`, and it is the one
  effect written as plain text, not JSON
  ([ADR 0012](docs/adr/0012-release-0.2.1-compaction-and-tool-batch.md)). Each codec
  delivers what its host can and rejects the rest with `HOOK_EFFECT_UNSUPPORTED`, never
  converting it.
- **Unknown events.** A codec decodes any event with a string `hook_event_name`: session
  and working directory when the host sent them as strings, everything in `native.input`.
  For an event the codec has no rules for, only `no-decision` encodes.
- **Open unions.** `HostKind`, `HostSurface`, `ContextPlacement`, the effect kinds and
  `ErrorCode` may gain members in a minor release; keep a default branch. Removing or
  renaming a member is a breaking change.

`main()` reads stdin, decodes it with the codec, runs the handler, validates the effect
or effects, encodes them as one output and writes stdout once. It never calls `process.exit`.

`restoreUserEnv(env)` (from 0.3.0) returns the environment the user had before the starter
cleaned it, for a program the entry starts that must not run on Bun's cleaned environment
(a `claude` or `codex` it launches): the starters keep the user's values as
`GETTY_BUN_ORIG_<name>` with the marker `GETTY_BUN_ENV_SAVED=1`
([ADR 0014](docs/adr/0014-starter-keeps-the-user-environment.md); `bootstrap/README.md`,
"Starting Bun: no project configuration"). Without the marker it returns a plain copy of
`env`; it never changes `env`.

### Entry pattern

```ts
import { main } from "@getty/agent-bun-runtime";

process.exit(await main({ codec, handler }));
```

`main()` stops reading stdin once the object is read, so `process.exitCode = await
main(...)` also ends the process while the host keeps stdin open, but only when nothing
else keeps Bun running: a timer or socket the handler left open would hold the hook until
the host's timeout. `process.exit` ends it as soon as `main()` has returned, and by then
`main()` has written everything. Executed for both forms with stdin held open by a test
through `Bun.spawn`, not by a real host: on Linux (`test/entry.test.ts`, Bun 1.4.5,
linux-x64-baseline), and on Windows in CI run
[45883791115](https://github.com/Getty/agent-bun-runtime/actions/runs/45883791115)
(`windows-latest`, image windows-2025-vs2026, Bun 1.4.5), directly in `sdk checks
(windows)` and through both Windows starters in `gate (windows powershell)` and `gate
(windows pwsh)`.

### The Codex codec

```ts
import { main } from "@getty/agent-bun-runtime";
import { codex } from "@getty/agent-bun-runtime/codex";

process.exit(await main({ codec: codex, handler }));
```

It handles the Codex command hooks `SessionStart`, `SubagentStart`, `UserPromptSubmit`,
`PreToolUse` and `PostToolUse`. Every rule is source-checked against openai/codex
`3f65e9f`, with file and line in `src/codex.ts`; `add-context` on `PreToolUse` (from
0.3.3, k85) is also executed against codex-cli 0.153.4 (`codex exec`, Linux x64,
2026-12-08): alone, beside `deny` and beside `tool-input`, the context reached the model.

| Event | Envelope | Effects | stdout |
|---|---|---|---|
| `SessionStart` | `hostSessionId` from `session_id`, `hostWorkingDirectory` from `cwd` | `no-decision`; `add-context` at `session-start-input` | Nothing; `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":…}}` and LF |
| `SubagentStart` | As `SessionStart`, plus `hostTurnId` from `turn_id` | `no-decision`; `add-context` at `subagent-input` | Nothing; the same object with `SubagentStart` |
| `UserPromptSubmit` | As `SubagentStart` | `no-decision`; `add-context` at `prompt-input` | Nothing; the same object with `UserPromptSubmit` |
| `PreToolUse` | As `SubagentStart`, plus `tool` from `tool_name` and `tool_input` | `no-decision`; `tool-permission` `deny`; `tool-input`; `add-context` at `tool-result` (from 0.3.3, k85) | Nothing; `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":…}}` and LF; `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":…}}` and LF; `add-context` adds `"additionalContext":…` last in the same object, or alone `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":…}}` and LF |
| `PostToolUse` | As `PreToolUse` | `no-decision`; `add-context` at `tool-result` | Nothing; the `additionalContext` object with `PostToolUse` |

- `notify-user` works on all five events: top-level `"systemMessage"`, which Codex shows
  the user as the hook's message (in the TUI under the hook's line), not the model. A
  list of effects becomes one object: `notify-user` beside another effect writes
  `{"hookSpecificOutput":{…},"systemMessage":…}` and LF, keys always in that order,
  whatever the order of the list; alone it writes `{"systemMessage":…}`. So `add-context`
  plus `notify-user` works on `SessionStart`, `SubagentStart`, `UserPromptSubmit` and
  `PostToolUse`, and `tool-permission` `deny` or `tool-input` plus `notify-user` on
  `PreToolUse`, where `add-context` also goes beside `deny` or `tool-input` into the same
  `hookSpecificOutput`. `tool-permission` with `tool-input` is `HOOK_EFFECT_UNSUPPORTED` (Codex
  fails the hook on `updatedInput` beside `deny`, and cannot allow), and one effect the
  codec cannot deliver fails the whole list.
- Only `hook_event_name` is required. The decoder checks the types only of the keys it
  lifts into the envelope: `session_id`, `cwd`, `turn_id` (where it becomes
  `hostTurnId`) and `tool_name` must be strings when present, else
  `HOOK_INPUT_INVALID`; `tool_input` may be any JSON. Every other key
  (`transcript_path`, `model`, `permission_mode`, `source`, `prompt`, `agent_id`,
  `agent_type`, `tool_use_id`, `tool_response`, unknown keys) stays in `native.input`
  unchecked, so a Codex release that changes one of them does not fail every hook; a
  handler that reads one checks its type itself. Phase 2 checked them all: a
  `SessionStart` or `SubagentStart` with, say, a number for `transcript_path` was
  `HOOK_INPUT_INVALID` and now decodes (k30, ADR 0009). Any other event is decoded
  generically, and only `no-decision` encodes for it (`""`). Every host key stays in
  `native.input`.
- `tool` is there only when both `tool_name` and `tool_input` are. `tool.name` is Codex's
  own name: `Bash` for shell commands and `apply_patch` for edits, with `tool.input`
  `{ "command": … }`; an MCP tool's name and arguments as they are.
- For every event but `SessionStart`, `hostSessionId` is the root thread's: Codex's
  `session_id` is shared by the root thread and all its subagents, and the parent
  thread's id is not in the hook input.
- `PreToolUse`: Codex can deny a call, not allow it or ask about it: `tool-permission`
  `allow` or `ask` is `HOOK_EFFECT_UNSUPPORTED`, and so is a `deny` reason that is only
  white space (Codex trims it and would fail the hook). `tool-input` rewrites the call
  and grants nothing: Codex needs `permissionDecision: "allow"` beside `updatedInput`,
  and the tool's own approval still runs on the rewritten call. For `Bash` and
  `apply_patch` the new input must be exactly `{ "command": <string> }` (Codex reads
  nothing else and would drop other keys without a word), else
  `HOOK_EFFECT_UNSUPPORTED`; without `tool` in the invocation `tool-input` is
  unsupported too. `add-context` on `PreToolUse` is delivered at `tool-result` only (Codex
  puts it as a developer message after the tool call, before its output).
- Any other placement, a string to write with an unpaired UTF-16 surrogate (context
  text, `notify-user` text, reason, or any key or string of the new input), or any other
  effect kind is `HOOK_EFFECT_UNSUPPORTED`.
- Exit codes on `UserPromptSubmit`, `PreToolUse` and `PostToolUse` (source-checked):
  exit 2 with non-empty stderr blocks the prompt or the tool call, with stderr trimmed
  as the reason (`codex-rs/hooks/src/events/user_prompt_submit.rs:229-245`,
  `pre_tool_use.rs:268-284`); on `PostToolUse` it rejects the result as feedback to the
  model, the tool has already run (`post_tool_use.rs:264-280`,
  `codex-rs/core/src/tools/registry.rs:1093`). Exit 1 fails the hook and Codex goes
  on, unless the hook is configured with `onFailure: "block"` and runs synchronously
  (`pre_tool_use.rs:285-305`, `codex-rs/hooks/src/events/common.rs:74-90`). An async
  hook (`"async": true`) can apply neither exit 2 nor a decision
  (`codex-rs/hooks/src/engine/mod.rs:199-214`).
- Exit 2 on events the codec decodes generically (source-checked): on `Stop` and
  `SubagentStop` exit 2 with non-empty stderr blocks the stop and the stderr becomes the
  continuation prompt, so Codex keeps working with the SDK's error line as its prompt
  (`codex-rs/hooks/src/events/stop.rs:330-355`,
  `codex-rs/core/src/session/turn.rs:882-899`); on `PermissionRequest` it denies the
  request (`permission_request.rs:263-278`). On `PreCompact` and `PostCompact` exit 2 is
  a plain failure like 1 (`compact.rs:318-325`). Hence `"closed"` only on entries that
  serve nothing but `PreToolUse` or `UserPromptSubmit` ([Exit codes](#exit-codes)).
- In Codex any non-zero exit fails a start hook: stdout and stderr are discarded, so the
  SDK's stderr line is not shown (source-checked,
  `codex-rs/hooks/src/events/session_start.rs:316-330`). The turn stops only when the
  hook is configured with `onFailure: "block"` and runs synchronously (source-checked,
  `codex-rs/hooks/src/events/common.rs:74-90`, `codex-rs/hooks/src/engine/mod.rs:216-226`,
  `session_start.rs:345-348`).

### The Claude Code codec

```ts
import { main } from "@getty/agent-bun-runtime";
import { claudeCode } from "@getty/agent-bun-runtime/claude-code";

process.exit(await main({ codec: claudeCode, handler }));
```

It handles the Claude Code command hooks `SessionStart`, `UserPromptSubmit`,
`PreToolUse`, `PostToolUse`, `CwdChanged`, `PreCompact` and `PostToolBatch`. Every rule is
doc-checked against the hooks reference (https://code.claude.com/docs/en/hooks, fetched
2026-11-26, and 2026-11-30 for `PreCompact` and `PostToolBatch`) and source-checked
against the bundled JavaScript of `@anthropic-ai/claude-code` 2.1.332, with line and byte
offset in `src/claude-code.ts`. Executed through loadguard's recorded payloads (Claude
Code 2.1.283, loadguard k7), which the fixtures reuse, and, for `PreCompact` and
`PostToolBatch`, by hand-written hooks writing the same bytes on Claude Code 2.1.332 in
`-p` (2026-11-30); no real Claude Code has run the codec itself yet.

| Event | Envelope | Effects | stdout |
|---|---|---|---|
| `SessionStart` | `hostSessionId` from `session_id`, `hostWorkingDirectory` from `cwd` | `no-decision`; `add-context` at `session-start-input`; `notify-user` | Nothing; `{"systemMessage":…,"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":…}}` and LF |
| `UserPromptSubmit` | As `SessionStart` | `no-decision`; `add-context` at `prompt-input`; `notify-user` | Nothing; the same object with `UserPromptSubmit` |
| `PreToolUse` | As `SessionStart`, plus `tool` from `tool_name` and `tool_input` | `no-decision`; `tool-permission` `allow`, `deny` or `ask`; `tool-input`; `add-context` at `tool-result` (from 0.3.3, k84); `notify-user` | Nothing; `{"systemMessage":…,"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":…,"permissionDecisionReason":…,"updatedInput":…,"additionalContext":…}}` and LF |
| `PostToolUse` | As `PreToolUse` | `no-decision`; `add-context` at `tool-result`; `notify-user` | Nothing; the `SessionStart` object with `PostToolUse` |
| `CwdChanged` | As `SessionStart`; `old_cwd` and `new_cwd` in `native.input` | `no-decision`; `notify-user` | Nothing; `{"systemMessage":…}` and LF |
| `PreCompact` | As `SessionStart`; `trigger` and `custom_instructions` in `native.input` | `no-decision`; `compaction-instructions`, alone | Nothing; the text and LF, not JSON |
| `PostToolBatch` | As `SessionStart`; `tool_calls` in `native.input`, no `tool` | `no-decision`; `add-context` at `tool-batch-result`; `notify-user` | Nothing; the `SessionStart` object with `PostToolBatch` |

A handler's list of effects becomes one object; a key is there only when an effect fills
it (`permissionDecisionReason` only when the `tool-permission` has a reason). The key
order is fixed, whatever the list's order: `systemMessage`, `hookSpecificOutput`, and
inside it `hookEventName`, `permissionDecision`, `permissionDecisionReason`,
`updatedInput`, `additionalContext`. One effect the event cannot deliver rejects the whole
list.

- Only `hook_event_name` is required. The decoder checks only the keys it lifts into the
  envelope (ADR 0009): `session_id` and `cwd` on the seven events and `tool_name` on
  `PreToolUse` and `PostToolUse` must be strings when present, `null` included (the
  2.1.332 schemas have no nullable there); otherwise `HOOK_INPUT_INVALID`. `tool_input`
  may be any JSON. Every other key (`transcript_path`, `prompt`, `model`, `effort`,
  `mcp_server`, `duration_ms`, ...) is not checked, so a Claude Code release that changes
  its type does not fail every hook. Any other event is decoded generically, and only `no-decision` encodes for it (`""`): Claude Code
  discards `systemMessage` on many events or hands it to Claude, so `notify-user` is not
  offered there. Every host key stays in `native.input`.
- Claude Code has no turn id, so `hostTurnId` is never set. `tool` is there only when
  both `tool_name` and `tool_input` are; `tool.input` is what the model sent (recorded:
  only the keys it passed, no defaults).
- `tool-input` alone writes `updatedInput` without a `permissionDecision`: it replaces the
  whole input and grants nothing, the permission rules run against the new input. Doc:
  "With no `permissionDecision`, auto mode can deny the changed call"; executed on 2.1.283
  by loadguard (the rewritten command ran). With `tool-permission` `allow` the rewritten
  call is approved, with `ask` the user sees it; `allow` with `tool-input` is what
  `AskUserQuestion` and `ExitPlanMode` need. `deny` with `tool-input` is
  `HOOK_EFFECT_UNSUPPORTED`: the docs give the pair no meaning.
- `tool-permission` `allow` still leaves the user's deny and ask rules in force; the
  reason of an `allow` goes to the debug log only, of a `deny` to Claude, of an `ask` to
  the permission prompt.
- `add-context` on `PreToolUse` (from 0.3.3, k84) goes to `additionalContext`, which
  Claude Code places next to the tool result, alone or beside any `tool-permission`: with
  `deny` the model gets the reason and the context (executed on Claude Code 2.1.339 in
  `-p`, Linux x64, 2026-12-08, through this codec and `main()`: alone, with `allow` and
  with `deny`; with `ask` source-checked only).
- `add-context` on `CwdChanged`, any other placement, `tool-permission` or `tool-input` on another
  event, or any other effect kind is `HOOK_EFFECT_UNSUPPORTED`. Text with an unpaired
  UTF-16 surrogate is written as a `\u` escape and delivered: Claude Code reads hook
  stdout with `JSON.parse`, which accepts it (what happens to it after that is not
  checked). In the plain text of `compaction-instructions` it becomes U+FFFD.
- `notify-user` is the top-level `systemMessage`, a "warning message shown to the user".
  On `CwdChanged` Claude Code shows it in interactive sessions as a brief terminal
  notification only; it does not reach the SDK message stream or a `-p` run. A hook
  declared `async` delivers its `systemMessage` to Claude on the next turn instead of
  showing it, which the codec cannot see: do not declare a `notify-user` hook async.
- Claude Code caps each `additionalContext` and `systemMessage` at 10,000 characters; a
  longer one is saved to a file in the session directory and replaced by the path and a
  2,000-character preview. The codec does not enforce the cap.
- `CwdChanged` has no decision control; `watchPaths` is not in the vocabulary.
- `PreCompact`: Claude Code appends the trimmed stdout to the instructions for the
  compaction summary, after the user's `/compact` text and a blank line, on manual and
  auto compaction; the user sees it on a manual `/compact`. A stdout that starts with `{`
  may be read as hook JSON first (a valid object would be appended verbatim, an invalid one
  fails the hook), so `compaction-instructions` whose trimmed text is blank or starts with
  `{`, or that comes with any other effect, is `HOOK_EFFECT_UNSUPPORTED`; so is
  `notify-user` there, whose `systemMessage` Claude Code discards. Text over 10,000
  characters is cut with a marker; the codec does not enforce it. Doc-checked
  (`hooks.md:842`, `:3517-3519`), source-checked and executed on 2.1.332.
- `PostToolBatch` fires once after all tool calls of a batch have resolved, without a
  matcher, so on every batch, even an empty one: keep the entry cheap. `additionalContext` reaches the
  model once, after every tool result of the batch, before the next request.

**One entry for both hosts.** The SDK never guesses the host from the environment (Codex
sets `CLAUDE_PLUGIN_ROOT` too, ADR 0009). An entry that serves both takes the codec from
its own argument in the hook command, for example
`getty-bun.sh run dist/hook.js claude-code` in `hooks/hooks.json` and
`getty-bun.sh run dist/hook.js codex` in the Codex hook configuration:

```ts
import { main, type HookCodec } from "@getty/agent-bun-runtime";
import { claudeCode } from "@getty/agent-bun-runtime/claude-code";
import { codex } from "@getty/agent-bun-runtime/codex";

const codecs: Record<string, HookCodec> = { "claude-code": claudeCode, codex };
const codec = codecs[process.argv[2] ?? ""];
if (codec === undefined) {
  process.stderr.write(`hook: unknown host ${JSON.stringify(process.argv[2])}\n`);
  process.exit(1);
}
process.exit(await main({ codec, handler }));
```

The handler reads `invocation.host.kind` when the hosts need different answers.

### Exit codes

| Code | When | stdout | stderr |
|---|---|---|---|
| 0 | The effect was encoded and written | The encoded effect; nothing for `no-decision` | Nothing from the SDK |
| 0 | Every failure, with `onFailure: "silent"` | Nothing | One line: `agent-bun-runtime: <CODE>: <message>` |
| 1 | Every failure, typed or not, with `onFailure: "open"` (the default) | Nothing | One line: `agent-bun-runtime: <CODE>: <message>` |
| 2 | Every failure, with `onFailure: "closed"` | Nothing | The same line |

The SDK returns 2 only when the entry chose `onFailure: "closed"`: both hosts read exit 2
on `PreToolUse` and `UserPromptSubmit` as a block, and Codex blocks only with a non-empty
stderr, which the one line always is (Codex source-checked at `3f65e9f`:
`codex-rs/hooks/src/events/pre_tool_use.rs:268-284`, `user_prompt_submit.rs:229-245`,
see [The Codex codec](#the-codex-codec); Claude Code doc-checked below). Exit 2 is not
a block on these two events alone: in both hosts it acts on other events too, on `Stop`
and `SubagentStop` by keeping the agent working (below). So `"closed"` belongs only on an
entry whose hooks serve nothing but `PreToolUse` or `UserPromptSubmit`: a guard there that
must not let a tool call or a prompt through when it fails picks `"closed"`. An entry that
also serves any other event keeps `"open"`; a guard that needs `"closed"` gets its own
entry for those two events, or its own hook command whose argument the entry maps to the
policy. `main()` sees only the event at hand, not the events its command is wired to, so
the SDK does not check this rule. With `"open"` the host goes on, except where any
non-zero exit counts (Claude Code's `WorktreeCreate` and `WorktreeRemove`, below).
`"silent"` is for a guard that must stay invisible on broken input, where `"open"` would
make the host show a hook error: a failure exits 0 with nothing on stdout, the bytes a
`no-decision` ends with, so the host goes on as if the entry had decided nothing. The
trade-off: the failure shows only where the host logs a hook's stderr, and a guard on
`PreToolUse` or `UserPromptSubmit` lets the tool call or prompt through without a word. An
`onFailure` other than `"open"`, `"closed"` or `"silent"` is
`INTERNAL_ERROR` and exit 1, before stdin is read: the intended policy is unknown. The
codes stay within 0–255. On `OUTPUT_FAILED` stdout may
already hold bytes. Line breaks in the message become spaces. The codes:

| Code | Meaning |
|---|---|
| `HOOK_INPUT_INVALID` | stdin is empty, incomplete, too large, not UTF-8, not JSON, not an object, or unreadable; or the codec found the host object malformed |
| `HOOK_EFFECT_INVALID` | The handler returned no effect, a malformed one, or one with unknown fields; a `deny` without a reason; a `tool-input` that is not a plain JSON object; an empty list, a list with two effects of one kind, or `no-decision` beside another effect |
| `HOOK_EFFECT_UNSUPPORTED` | A kind, audience, placement or decision outside the vocabulary, or an effect or combination of effects the codec cannot deliver for this event (for an event without rules: anything but `no-decision`) |
| `HANDLER_FAILED` | The handler threw or rejected with something other than an `AgentRuntimeError` |
| `OUTPUT_FAILED` | Writing stdout failed (bytes may already be written) |
| `INTERNAL_ERROR` | Any other untyped error, naming the stage (a bug in the SDK or a codec), a `codec` that is not this package's, or an invalid `onFailure` |

An `AgentRuntimeError` the handler throws keeps its own code. Through a starter, the
entry's exit code reaches the host unchanged.

In Claude Code (doc-checked against https://code.claude.com/docs/en/hooks, fetched
2026-11-26T20:08Z and again at 21:44Z with identical content; line numbers of its
markdown `hooks.md`; not executed):

- Exit 2 with nothing on stdout is a blocking error, and the stderr is the reason
  (`hooks.md:808`, `:817`, `:850`). On `PreToolUse` it blocks the tool call and routes
  like `deny`: Claude sees the stderr as the denial reason (`:1038`, `:2098`). On
  `UserPromptSubmit` it rejects the prompt, and the stderr is treated like a block's
  `reason`, which is shown to the user (`:1040`, `:1588`). On `PostToolUse` Claude sees
  the stderr, the tool has already run (`:1050`); on `SessionStart` and `CwdChanged` the
  user sees it and nothing is blocked (`:1056`, `:1059`).
- Exit 2 acts on further events (table "Exit code 2 behavior per event",
  `:1030-1071`). On `Stop` it keeps Claude from stopping and the conversation goes on
  (`:1043`); on `SubagentStop` the subagent keeps working (`:1044`). It blocks compaction
  on `PreCompact` (`:1062`) and keeps a configuration change from taking effect on
  `ConfigChange` (`:1048`); it blocks or rolls back `UserPromptExpansion`,
  `PreSkillShellCommand`, `TeammateIdle`, `TaskCreated`, `TaskCompleted`,
  `PostToolBatch`, `PreModelSwitch`, `Elicitation` and `ElicitationResult`
  (`:1041-1069`). On `WorktreeCreate` and `WorktreeRemove` every non-zero exit, 1
  included, makes the operation fail (`:1068-1069`). A `"closed"` entry that fails on
  `Stop`, `SubagentStop`, `TeammateIdle` or `TaskCompleted` sends Claude back to work,
  and Claude cannot repair a hook that fails; that is why Claude Code's own
  `"onFailure": "block"` has no effect on those events (`:992-994`), while the SDK's
  exit 2 is a real exit 2 there.
- Exception: when a `Stop`, `SubagentStop` or `TaskCompleted` hook, or a plugin's
  `UserPromptSubmit` hook, exits 2 with nothing on stdout and its stderr says a file is
  missing, such as `No such file or directory`, Claude Code treats it as a non-blocking
  error (`:823`). The SDK's line carries the handler's error message, so a `"closed"`
  entry whose handler fails with such a message does not block on those events.
- Exit 1 with nothing on stdout is a non-blocking error: the action goes ahead and a
  `<hook name> hook error` notice carries the stderr (`:809`, `:817`, `:880-882`),
  unless the hook is configured with `"onFailure": "block"` (Claude Code 2.1.295 or
  later), which makes it act like exit 2 on that event (`:942`, `:984`, `:990`).

### stdin

- `main()` reads **one complete JSON object**, not to the end of input, and does not
  depend on the host closing stdin (plan, "Host checks in phases 3a and 3b").
- One leading UTF-8 byte order mark (`EF BB BF`) is skipped, then whitespace; anything
  else before `{`, a second byte order mark or one after whitespace included, is an
  error. RFC 8259 section 8.1 lets a parser ignore the mark, and Windows PowerShell 5.1
  can write one into a child's redirected stdin under code page 65001 (not checked). The
  Windows starter avoids it by resetting that encoding (source-checked, read but not run:
  `bootstrap/getty-bun.ps1:851-856`).
  A scan that tracks strings and escapes finds the end of the object; `JSON.parse` then
  validates it.
- After the object it stops reading and cancels the stream: bytes that arrived in the
  same chunk after the object are read and dropped (not used), and nothing further is
  read. A stream reader left open keeps Bun 1.4.5 running while stdin is open (executed,
  linux-x64-baseline).
- Bounded: at most `maxInputBytes` (default 1 MiB; `Infinity` for none, from 0.2.2) up to the
  end of the object, a leading byte order mark and whitespace included; reading stops at the
  bound.

### stdout

All hook output goes through one function that writes it once and writes nothing when it
is empty: Bun 1.4.5 on Windows fails an empty `Bun.write` to a stdout pipe with `EINVAL`
(CI 45572032454). Handlers must not write to stdout themselves; diagnostics go to
stderr.

### Testing a hook: `@getty/agent-bun-runtime/testing`

The kit a consumer's test files import ([ADR 0013](docs/adr/0013-test-kit-in-the-sdk.md)).
It runs under `bun test` with the plugin's pinned Bun and holds what each consumer used to
build for itself. It is for test files only: no hook entry imports it, a hook bundle stays
as it was, and only `conformance()` imports `bun:test`.

| Export | What it does |
|---|---|
| `sandbox({ root, mirror?, extraEnv? })`, `useMirror`, `cleanupAll`, `track` | A fresh temporary directory with its own `HOME`, `GETTY_HOME`, `CODEX_HOME` and cache dirs; `root` is your plugin root (its `bootstrap/` holds your starters), used where it is. Call `afterEach(cleanupAll)` at the top of a test file. `cleanupAll` removes every sandbox made with `sandbox()` and runs every function given to `track()`, last in first out, since its previous run, whichever test file or helper made them. The sandbox of a `conformance()` suite is not among them: the suite removes its own at its end. |
| `starter(sb, args, opts?)`, `starterCmd`, `starterKind`, `status(sb)` | Calls `getty-bun.sh` or `.ps1` (`GETTY_BUN_TEST_STARTER=sh|powershell|pwsh`) from the sandbox; throws on a timeout and on a starter exit 2. |
| `readySlot(sb)` | Publishes a slot the starter calls ready, without a download: `bin/bun` is the Bun running the test. |
| `run(cmd, opts)`, `killTree` | A bounded process run: stdout, stderr, exit code, `keepStdinOpen` (how a host leaves stdin), tree kill on Windows. |
| `hostInput(host, event, fields?)`, `hostInputObject`, `hostEvents` | A valid hook object as a host writes it: the 7 Claude Code events (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolBatch`, `PreCompact`, `CwdChanged`; any other name gets the keys every event has, `session_id`, `transcript_path` and `cwd`, and what else it carries is for `fields`) and the 5 Codex events (`SessionStart`, `SubagentStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`). `fields` overlays keys; `undefined` removes one. `hostInput` is the stdin text: for Claude Code compact JSON and one LF, as the host writes it; for Codex compact JSON without one. `hostInputObject` is the object. The tables behind them (`CLAUDE_CODE_INPUTS`, `CODEX_INPUTS`, `CLAUDE_CODE_GENERIC_INPUT`) are frozen. |
| `eventRule(host, event)` | What the codec of `host` delivers for `event` (the placement of `add-context`, `tool-permission`, plain-text `compaction-instructions`). It mirrors the codecs, a copy held by a test that drives `main()` with every effect on every event: use it to choose scenarios, not as the codec's specification. |
| `expectHostOutput(host, event, result)`, `expectHookFailure(result, onFailure, code?)` | The host's rules for what a hook prints (empty, one JSON object and one LF, no CR, `PreCompact` as plain text) and for a failed hook (the exit of `onFailure`, empty stdout, one `agent-bun-runtime: <CODE>: ` line). They throw an `Error`. |
| `makeHostile`, `hostileEnv`, `markersLeft` | The hostile project of the gate: a `bunfig.toml` preload, `[define]`, `.env.local` and `BUN_OPTIONS` that must not reach a hook started through the starter. |
| `startServer(routes, opts?)`, `archivePath` | A local archive server for `GETTY_BUN_MIRROR` (ranges, cuts). |
| `pinMatches(pkgPath, opts?)` | `gettyBun` in `package.json` against the starters' pin blocks and the running Bun, offline; throws with every finding. |
| `conformance({ host, events, entry?, options?, ... })` | The scenario suite, below. |

```ts
import { afterEach, expect, test } from "bun:test";
import { cleanupAll, hostInput, readySlot, sandbox, starter } from "@getty/agent-bun-runtime/testing";

afterEach(cleanupAll);

test("the hook ends and answers through the starter", async () => {
  const sb = await sandbox({ root: process.cwd() });
  await readySlot(sb);
  const r = await starter(sb, ["run", "dist/hook.js", "claude-code", "SessionStart"], {
    stdin: hostInput("claude-code", "SessionStart"),
    keepStdinOpen: true,
  });
  expect(r.code).toBe(0);
});
```

**`conformance()`** registers one set of scenarios per event, so that "this hook answers this
event as the host requires" means the same for every plugin. Call it at the top level of a
test file. It has two modes; give one or both:

- `entry` (process mode): the bundled artifact as a process, under the running Bun or, with
  `via: "starter"`, through `getty-bun.sh run` on a ready slot. It checks the answer to valid
  input with stdin left open, six malformed inputs (empty, text, array, string, truncated,
  no `hook_event_name`: `HOOK_INPUT_INVALID`, the failure exit of `onFailure`, one stderr
  line), input over `maxInputBytes` (skipped, with the reason, when the bound is over 8 MiB)
  and, on Windows only, input with CRLF line breaks and no CR in the answer. Off Windows the
  CRLF scenario is registered as a skip whose name and console line say it is not checked
  there. Whether a host or shell on Windows ever writes CRLF into the hook input is not
  checked either (both hosts write compact JSON). The answer to valid input may carry no
  `agent-bun-runtime: <CODE>: ` line: with `onFailure: "silent"` a failed hook ends with exit 0
  and empty stdout, and that line is all that shows it. `entry` must be an absolute path (with
  `via: "starter"` inside `root`, which on Windows means on the same drive).
- `options` (in-process mode): your `options(argv)`, the `MainOptions` your entry passes to
  `main()`, kept apart from the start. The suite replaces the handler and drives `main()`
  with injected stdin and stdout: no decision, `add-context` at the event's placement and at
  256 KiB, a `PreToolUse` deny, `PreCompact` instructions, a throwing handler
  (`HANDLER_FAILED`), an effect the event cannot carry (`HOOK_EFFECT_UNSUPPORTED`), invalid
  input never reaching the handler, and that the options name the host's codec and agree with
  your declared `onFailure` and `maxInputBytes`; refused compaction text (empty:
  `HOOK_EFFECT_INVALID`; blank or starting with `{`, also after white space:
  `HOOK_EFFECT_UNSUPPORTED`); and that `options` returns null for the arguments of the other
  host. An entry that serves both hosts says so with `hosts: ["claude-code", "codex"]`.

```ts
import { conformance } from "@getty/agent-bun-runtime/testing";
import { join } from "node:path";
import { options } from "../src/options.js";

conformance({
  host: "claude-code",
  events: ["SessionStart", "UserPromptSubmit", "PreCompact"],
  entry: join(import.meta.dir, "..", "dist", "hook.js"),
  argv: (event) => ["claude-code", event],
  env: (sb) => ({ CLAUDE_PLUGIN_DATA: join(sb.tmp, "data") }),
  options: (argv) => options(argv),
  onFailure: "silent",
});
```

Evidence: the kit's host input is synthetic and valid for the codecs; the fixtures it is
compared with are schema-checked or recorded (`test/fixtures/*/README.md`). A conformance
run proves the codec and the hook's wiring through real pipes, not a host, and its Windows
scenario has not run on Windows yet (not checked).

### Configuration: YAML and requirements, `@getty/agent-bun-runtime/config`

A plugin that reads a human-edited configuration (YAML, as Getty's guideline says) and
states what it needs from the machine uses this module. It adds no dependency and no
parser: `Bun.YAML.parse` and `Bun.YAML.stringify` are Bun's own (1.4.5, source-checked
against the pinned Bun, executed on Linux). A hook entry that does not import it does not
carry it ([ADR 0015](docs/adr/0015-yaml-and-requirements-in-the-runtime.md)).

```ts
import {
  parseYaml, readYamlFile, stringifyYaml, ConfigError,
  requirementsOf, checkRequirements, formatFindings, requirementsMet,
} from "@getty/agent-bun-runtime/config";

const config = readYamlFile(join(root, "plugin.yaml"), { strict: true }); // throws ConfigError
const findings = checkRequirements(requirementsOf(config));
process.stderr.write(formatFindings(findings)); // name<TAB>status<TAB>detail
if (!requirementsMet(findings)) process.exit(1);
```

- `parseYaml(text, { file?, strict? }): unknown`, `readYamlFile(path, { strict? }): unknown`
  (synchronous, UTF-8 only), `stringifyYaml(value, { indent? }): string` (final newline).
  CRLF and a leading BOM are accepted and change no value. Several documents give an array
  (as Bun does) unless `strict` forbids them.
- **Errors** are `ConfigError extends AgentRuntimeError` (`code` `CONFIG_INVALID` or, for a
  file that cannot be read or decoded, `CONFIG_UNREADABLE`; `stage` `"config"`) with `file`,
  `line`, `column` (1-based), `path` (the key path of a malformed value) and `reason`. The
  message starts with the place: `plugin.yaml:3:4: ...`.
- **Where a syntax error is.** Bun 1.4.5 attaches `line` and `column` to the error, but they
  are the position of the JavaScript call to `Bun.YAML.parse`, not of the YAML (the same
  numbers for every input, measured; the earlier "wrong numbers" of the hub's probe were
  this). The module therefore finds the position itself, by parsing prefixes of the text:
  the line is where the construct that cannot be completed starts, the column the first
  character that makes the line fail. For a flow sequence that never closes, that is its
  opening line. Above 2000 lines the error has no position, only the file. Strict-rule
  positions are exact.
- **`strict`**: `true`, or an object that turns rules on one by one (`duplicateKeys`,
  `anchors` for anchors, aliases and merge keys, `tags`, `multiDocument`, `complexKeys` for
  `? key`). Without it, Bun's parser as it is: a duplicate key keeps the last value without
  a word, an alias shares the object. skilletor's subset parser refuses anchors, aliases and
  tags; `strict: true` is the same rule on the full parser. The strict scan runs only on
  text Bun accepted and follows block mappings, sequences, flow collections and quoted,
  block and multi-line plain scalars; it does not evaluate YAML, so a rule it cannot see
  (a duplicate key behind an explicit `? ` key) is why `complexKeys` exists.
- **`requires:`** is a block a consumer writes in its configuration. All keys are
  optional, unknown keys are an error:

  ```yaml
  requires:
    runtime: { contractVersion: 1 }   # equal to the runtime's contract version
    bun: ">=1.4.5"                    # semver range against Bun.version
    host: [codex, claude-code]        # one of; codex, claude-code, hermes
    platform: [linux, darwin]         # one of; linux, darwin, windows
    env:
      HOME:                           # set and not empty
      API_URL: "^https://"            # set and matching (an unanchored RegExp)
      DEBUG: { optional: true }
    tools:
      git: ">=2.30"                   # on PATH, `--version` satisfies the range
      rg:                             # on PATH
      jq: { version: ">=1.6", optional: true, versionArgs: ["--version"] }
  ```

  `parseRequirements(value)` validates and normalizes (and accepts its own output);
  `requirementsOf(config)` takes the `requires` key of a parsed document;
  `checkRequirements(requires, context?)` returns `Finding[]` (`name`, `status`
  `ok|missing|warn`, `detail`) in the order runtime, bun, host, platform, env, tools.
  `missing` is a requirement not met; `warn` an optional one not met or one that cannot be
  verified (no host given, no version in the tool's output). A finding never contains a
  variable's value. `formatFindings` prints `name<TAB>status<TAB>detail` lines, the format of
  `ack-doctor`; `requirementsMet` is true when no finding is `missing`. The context
  (`env`, `host`, `platform`, `bunVersion`, `contractVersion`, `which`, `run`) defaults to
  the real process; a tool with a version range is run once, `--version`, 5 seconds at most,
  nothing else is run. Version ranges are checked by `Bun.semver`, which accepts nonsense
  as true, so a range outside the plain comparator forms is rejected when parsed; a tool's
  `2.43` is read as `2.43.0`.
- The test kit has `yamlDir()`, `writeYaml(dir, name, text, { eol: "crlf", bom: true })` and
  `withCrlf(text)` for YAML fixtures in the shapes a Windows editor writes.

### Developing

```sh
bun install --frozen-lockfile
bun run typecheck      # tsc over src/ and test/
bun run test           # bun test ./test/ (a bare test/ also matches bootstrap/test)
bun run build          # dist/; bun pm pack runs it as prepack
bun pm pack --dry-run  # dist/, README.md, LICENSE, package.json
```

Dev dependencies: `typescript` (typecheck, JavaScript and declarations) and `@types/bun`
(types of the Bun APIs, pinned to the Bun pin). `tsc` starts with `#!/usr/bin/env node`;
`bunfig.toml` (`[run] bun = true`) makes `node` resolve to Bun in the scripts and in the
prepack of `bun pm pack`, so all of the above need only the pinned Bun, also where a
Node is installed. Executed on Linux only (Bun 1.4.5, linux-x64-baseline): with no
`node` on PATH, and with a failing `node` first on PATH. CI cannot show it on Windows:
`windows-latest` has a Node on PATH.

## License

Artistic License 2.0, see [LICENSE](LICENSE).
