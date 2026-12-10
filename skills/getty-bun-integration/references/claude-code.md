# Claude Code adapter

Claude Code is served by the codec `@getty/agent-bun-runtime/claude-code`, the POSIX
starter and, for a plugin that runs on Windows too, the polyglot `getty-bun.cmd`. The
codec is **doc-checked** against the hooks reference
(https://code.claude.com/docs/en/hooks, fetched 2026-11-26; for `PreCompact` and
`PostToolBatch` fetched again 2026-11-30) and **source-checked** against the bundled
JavaScript of `@anthropic-ai/claude-code` 2.1.332, with line and byte offset in
agent-bun-runtime `src/claude-code.ts`. **Executed** through payloads loadguard recorded
on Claude Code 2.1.283, which the codec's fixtures reuse, and for `PreCompact` and
`PostToolBatch` with hand-written hooks (not the codec) under Claude Code 2.1.332 in `-p`
against an isolated home, Linux x64, 2026-11-30 (agent-bun-runtime k75). **Executed**
through the codec under real Claude Code in `-p`, Linux x64: a probe through the codec and
`main()` on 2.1.339 (`PreToolUse` add-context, agent-bun-runtime k84), and on 2.1.340 the
consumer hooks of skilletor (`SessionStart`, `UserPromptSubmit`, `PostToolUse`), loadguard
(async install, `run-ready`, a `PreToolUse` deny), ruler (`ensure`, compaction
instructions on `/compact`) and thinktwice (deny, ask, block), each bundled on the codec
and run through the 0.3.3 starters; context, `systemMessage` and reasons reached the model
(2026-12-09, isolated `HOME`, `CLAUDE_CONFIG_DIR` and `GETTY_HOME`, card
`agent-bun-runtime k97`). A starter has run under real Claude Code in agent-irc's live
check K9 (hub-observed, Claude Code 2.1.332, Linux x64), which started agent-irc's MCP
server through the 0.1.0 starter, again through the 0.3.3 starter's `run` on 2.1.340
(k97), and on Windows in `claude -p` (Claude Code 2.1.340, card `agent-bun-runtime k89`;
"Windows: the dot-sourced polyglot", Evidence). Not checked: an interactive session with
these hooks, and `run-mcp` under any real Claude Code. Read
[contract.md](contract.md) for the declaration and the starter interface, [sdk.md](sdk.md)
for the entry.

## Contents

- [Run hooks through the starter](#run-hooks-through-the-starter)
- [What the codec delivers](#what-the-codec-delivers)
- [PreCompact: compaction instructions](#precompact-compaction-instructions)
- [PostToolBatch: context after a tool batch](#posttoolbatch-context-after-a-tool-batch)
- [Hot hooks: run-ready and silent guards](#hot-hooks-run-ready-and-silent-guards)
- [Exit codes in Claude Code](#exit-codes-in-claude-code)
- [Windows: the dot-sourced polyglot](#windows-the-dot-sourced-polyglot)
- [MCP servers](#mcp-servers)
- [Optional repair hint](#optional-repair-hint)
- [Review activation and validate](#review-activation-and-validate)

## Run hooks through the starter

`hooks/hooks.json` of a plugin that serves Claude Code on Linux and macOS only (on Windows
too: [the polyglot line](#windows-the-dot-sourced-polyglot)); this shape executed under
Claude Code 2.1.340 in `-p` on Linux x64 (loadguard's hooks, with `run` and `run-ready`,
card `agent-bun-runtime k97`), on macOS not checked:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "sh \"${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh\" run dist/hook.js claude-code",
            "timeout": 600
          }
        ]
      }
    ]
  }
}
```

Exec form, without a shell (Claude Code 2.1.139 or later; `sh` resolved on PATH, no
quoting): `"command": "sh", "args": ["${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh", "run",
"dist/hook.js", "claude-code"]`; not executed under Claude Code. Either `sh` line stays the
line for a Linux/macOS-only plugin: it needs neither the polyglot nor its dash workaround.

- The trailing `claude-code` names the host for an entry that serves Codex too
  ([sdk.md](sdk.md), "The entry"). Claude Code always reads `hooks/hooks.json`; Codex
  hooks go into a file of their own ([codex.md](codex.md)).
- Set `timeout` explicitly on every starter hook that may install (`run`, `ensure`),
  above `GETTY_BUN_LOCK_WAIT` (default 300 s) plus one download; 600 is illustrative.
  Documented ("Common fields"): command hooks default to 600 s, lowered to 30 s on
  `UserPromptSubmit`, `PreModelSwitch` and `PostModelSwitch` and to 10 s on
  `MessageDisplay`: too short for a first install. A hook that must stay short calls
  `run-ready` instead ([below](#hot-hooks-run-ready-and-silent-guards)).
- Never put a starter call on `SessionEnd`: its hooks share a 1.5 s budget, and a timeout
  set on a plugin-provided hook does not raise it (documented, "SessionEnd").
- Quote `"${CLAUDE_PLUGIN_ROOT}"` in shell form. Measured by windows-developer (Git Bash
  shell form): unquoted, a path with spaces breaks with exit 127; quoted, it survives.
- Matching hooks run concurrently (documented); neither array order nor a prompt hook is a
  setup barrier. The starter's lock is: after a plugin install or update the first hooks
  wait on it and exactly one downloads (starter side executed, scenario 2; under Claude
  Code not checked).
- Measured by windows-developer: Claude Code passes stdout through unchanged and reports
  a non-zero exit with stderr verbatim.
- No hook requires a Bun on PATH, and there is no separate install hook, except the
  `SessionStart` `ensure` of a plugin whose MCP server runs through the starter
  ([MCP servers](#mcp-servers)).
- The `systemMessage` of a hook declared `"async": true` goes to Claude on the next turn
  instead of the user (documented, `hooks.md:4301`; the codec cannot see the setting):
  never declare a hook async that returns `notify-user`. Whether Claude Code applies a
  decision from an async hook is not checked here; keep guards synchronous.

## What the codec delivers

The release's `docs/sdk.md`, "The Claude Code codec", has the table with the exact stdout.

- Events with rules: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
  `CwdChanged` (`old_cwd`, `new_cwd` in `native.input`), `PreCompact` (`trigger`,
  `custom_instructions` in `native.input`) and `PostToolBatch` (`tool_calls` in
  `native.input`, no `tool`). Any other event decodes generically and encodes only
  `no-decision`.
- Decode: only `hook_event_name` is required; a known key with the wrong JSON type, or
  `null`, is `HOOK_INPUT_INVALID`; `tool_input` and `tool_response` may be any JSON.
  `hostTurnId` is never set (Claude Code has no turn id); `tool.input` is what the model
  sent, only the keys it passed (recorded, 2.1.283).
- `add-context` at `session-start-input`, `prompt-input`, `tool-result` (`PreToolUse`
  and `PostToolUse`), `tool-batch-result` (`PostToolBatch`); not on `CwdChanged` or
  `PreCompact`. One `add-context` per list (the core rejects a second). Claude Code caps
  each `additionalContext` and `systemMessage` at 10,000 characters: a longer one is
  saved to a file and Claude gets the path and a 2,000-character preview. The codec does
  not enforce the cap.
- `PreToolUse`: `tool-permission` `allow`, `deny` or `ask`. `allow` still leaves the
  user's deny and ask rules in force; the reason of an `allow` goes to the debug log, of
  a `deny` to Claude, of an `ask` to the permission prompt. `tool-input` alone writes
  `updatedInput` without a decision: it replaces the whole input and grants nothing, the
  permission rules run against the new input (doc: "With no `permissionDecision`, auto
  mode can deny the changed call"; executed by loadguard on 2.1.283, the rewritten
  command ran). With `tool-permission` `allow` or `ask` both go into one output (what
  `AskUserQuestion` and `ExitPlanMode` need); with `deny` it is unsupported.
- `PreToolUse` with `add-context` at `tool-result`: tells the model something without
  deciding; alone, the call goes on as without the hook. It also goes beside any
  decision and beside `tool-input` (not both with `deny`), in one output; with `deny`
  the model gets the reason and the context. Claude Code puts it next to the call's
  result (executed through the codec on 2.1.339 in `-p`, Linux x64: alone, with
  `allow`, with `deny`).
- `notify-user`: top-level `systemMessage`, a warning shown to the user, on every event
  with rules but `PreCompact`, also beside another effect. On `CwdChanged` it is only a
  brief terminal notification in interactive sessions (skilletor measured on 2.1.322: in
  `-p` it reached neither the model nor `stream-json`).
- `compaction-instructions` on `PreCompact` only, alone, as plain text
  ([below](#precompact-compaction-instructions)).
- Text with an unpaired UTF-16 surrogate is written as a `\u` escape and delivered
  (Claude Code parses hook stdout with `JSON.parse`); what happens to it later is not
  checked. In `compaction-instructions`, plain text, it is written as U+FFFD.

## PreCompact: compaction instructions

`PreCompact` fires before Claude Code compacts the context, on `/compact` (`trigger`
`manual`, `custom_instructions` the command's argument or `null`) and on auto-compaction
(`auto`, `null`); the matcher is `manual` or `auto`. At exit 0 its stdout, as plain text,
becomes instructions for the compaction summary. A handler returns
`{ kind: "compaction-instructions", text }`; the codec writes the text as given and one
LF.

- **Alone.** No other effect goes with it, and `notify-user` and `add-context` are not
  offered on `PreCompact`: Claude Code discards `systemMessage` there, and hook JSON on
  `PreCompact` stdout is appended verbatim to the instructions. A list with another
  effect, and either of them on `PreCompact`, is `HOOK_EFFECT_UNSUPPORTED`.
- **Nothing that starts with `{`.** Claude Code may read stdout whose trimmed text
  starts with `{` as hook JSON: a valid object lands verbatim in the instructions, text
  that looks like JSON but does not parse fails the hook and is lost. Its rule is finer
  (text starting with `{` that does not end with `}` is plain text, hooks.md:835-837);
  the codec's is deliberately the simpler, stricter one: it rejects text whose `trim()`
  starts with `{`, and text that is empty after `trim()` (Claude Code would drop it), with
  `HOOK_EFFECT_UNSUPPORTED`. Start such text with a word.
- **Trimmed, after the user's text.** Claude Code trims the text, joins the texts of
  several `PreCompact` hooks with a blank line, and appends the result after the user's
  `/compact` text and a blank line, under "Additional Instructions:" in the summary
  prompt. A partial compaction puts the hook text before "User context: ..." instead.
- **Shown to the user** on a manual `/compact`, as "PreCompact [...] completed
  successfully: <text>"; auto-compaction does not show it. Write nothing private there.
- **Dropped for a subagent's compaction**: there only a block counts.
- **10,000 characters.** Longer text is cut, with a marker (`PreCompact` is the exception
  to the save-to-file rule of other hooks). The codec does not enforce or measure the
  cut; keep the text short.
- **Blocking.** Exit 2 blocks the compaction (on manual, stderr is shown to the user); a
  blocked auto-compaction is skipped, or the request fails when it was recovering from
  the context limit. So a `"closed"` entry that fails on `PreCompact` blocks compaction,
  as in [the exit codes](#exit-codes-in-claude-code): give a `PreCompact` entry
  `"open"` or `"silent"`. Exit 1 is a non-blocking error; its stdout is ignored.

Evidence: documented (hooks.md, fetched 2026-11-30T04:54:30Z): stdout as instructions
for the compaction summary, used only at exit 0 without a block (:842, :3519); the cut
(:3519) and the exception to the save-to-file rule (:1101); the discarded
`systemMessage` (:3500); the JSON detection of stdout (:835-837); a blocked
auto-compaction skipped, or the request failing (:3498). Source-checked on 2.1.332
(`src/claude-code.ts` names the offsets): exit 1 stdout ignored (only hooks that
succeeded without blocking contribute), the trim, the blank-line join, the order after
the user's text, the partial and subagent paths, the display. Executed on 2.1.332 in
`-p` against an isolated home, Linux x64, 2026-11-30, with hand-written hooks: a
plain-text instruction and the `/compact` argument both reached the summary, and the
transcript recorded the "completed successfully" line with the hook text; a valid JSON
object was appended verbatim; text in braces that did not parse failed the hook, and its
instruction was absent; exit 2 blocked the compaction. Not executed: an auto-compaction
(source-checked only, plus ruler's measurement 4), a blocked auto-compaction, exit 1, the
order of user and hook text inside the instructions, the codec itself.

## PostToolBatch: context after a tool batch

`PostToolBatch` fires once after every tool call of a batch has resolved, before the
next model request. It has no matcher, so it runs on every batch, and it can fire with
an empty batch. The input carries `tool_calls`, an array of `{tool_name, tool_input,
tool_use_id, tool_response}`, where `tool_response` is the serialized result the model
saw (a string in the run below), not `PostToolUse`'s structured output; the codec leaves
it unchecked in `native.input` and sets no `tool`.

- `add-context` at placement `tool-batch-result`:
  `{"hookSpecificOutput":{"hookEventName":"PostToolBatch","additionalContext":…}}` and
  LF. The model gets it once, after all the batch's tool results, as a system reminder
  "PostToolBatch hook additional context: <text>". Use `PostToolUse` and `tool-result`
  for context about one call.
- `notify-user`: top-level `systemMessage`, alone or beside the context, shown to the
  user.
- `tool-permission` and `tool-input` are `HOOK_EFFECT_UNSUPPORTED`.
- **Cost.** A command hook here starts the starter and Bun on every batch of every turn,
  like a hot `PreToolUse` guard on every call, and the next model request waits for it:
  treat it as a hot hook, `run-ready` with a short timeout
  ([Hot hooks](#hot-hooks-run-ready-and-silent-guards)).
- Exit 2 stops the agentic loop, so a `"closed"` entry that fails here stops Claude:
  keep it `"open"` or `"silent"`.
- The 10,000-character cap of `additionalContext` and `systemMessage` holds here too.

Evidence: documented (hooks.md, fetched 2026-11-30T04:54:30Z); source-checked on 2.1.332;
executed on 2.1.332 in `-p` against an isolated home, Linux x64, 2026-11-30, with a
hand-written hook: the context reached the model once, after the tool result, and the
`systemMessage` was recorded as a hook system message for the user (the interactive
display was not viewed). The empty batch is source-checked only.

## Hot hooks: run-ready and silent guards

A hook that runs on every tool call or prompt (a guard on `PreToolUse` or
`UserPromptSubmit`) needs a timeout of a few seconds, too short for a first install: the
host kills a `run` that is still downloading. From 0.2.0 such a hook calls `run-ready`
and leaves the install to `SessionStart`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command",
        "command": "sh \"${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh\" run dist/hook.js claude-code",
        "timeout": 600 } ] }
    ],
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [ { "type": "command",
        "command": "sh \"${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh\" run-ready dist/guard.js claude-code",
        "timeout": 5 } ] }
    ]
  }
}
```

On Windows too, both lines take the polyglot form of
[the Windows section](#windows-the-dot-sourced-polyglot) with `run` and `run-ready`. A
`SessionStart` whose entry has nothing to say may call `ensure` instead of `run`.

- `run-ready` with a `ready` slot is exactly `run`. With a `missing` slot it exits 0,
  writes nothing to stdout and one `getty-bun: ... run-ready skipped <entry>` line to
  stderr, and installs nothing: no lock, no wait, no download (contract.md, "Starter
  interface"; starter side executed, `bootstrap/test/run-ready.test.ts`, Linux `sh`). A
  slot still being installed by `SessionStart` is `missing` to it, so the guard does not
  wait for the install. `mismatch` and every other starter failure exit 1, as `run`.
- So until the first install has finished, the guard does nothing and the tool call goes
  ahead. A guard that must block when Bun is absent cannot use `run-ready`; it keeps `run`
  with a timeout above the lock wait plus one download.
- When `SessionStart` is declared `"async": true` (it then returns nothing the session
  needs), the first tool calls of a fresh session may meet a `missing` slot. Whether
  Claude Code holds the first turn until a synchronous `SessionStart` has ended is not
  checked here.
- 5 s is an example, not a measured bound. On Windows without Git Bash a hook pays two
  PowerShell starts before Bun (below); leave room for them.
- For the guard's own failures, `main({ onFailure: "silent" })` (0.2.0, [sdk.md](sdk.md)):
  every SDK failure (input, handler, effect, encoding) exits 0 with nothing on stdout and
  the one `agent-bun-runtime: <CODE>: <message>` line on stderr. To Claude Code that is a
  hook without a decision: no `hook error` notice, the action goes ahead (documented
  exit 0 behavior, not executed here). Whether the stderr line of an exit 0 hook reaches
  the user or only the debug log is not checked here. Pick `"silent"` for a guard that
  fails open and must stay invisible on broken input; `"closed"` (below) for one that
  fails closed.

## Exit codes in Claude Code

Documented (hooks reference, 2026-11-26; `PreCompact` and `PostToolBatch` 2026-11-30),
not executed unless an item says so:

- Exit 2 with nothing on stdout is a blocking error with stderr as the reason. On
  `PreToolUse` it blocks the call like `deny`; on `UserPromptSubmit` it rejects the
  prompt and shows stderr to the user; on `PostToolUse` Claude sees stderr, the tool has
  already run; on `SessionStart` and `CwdChanged` the user sees it and nothing is blocked.
- Exception: a `Stop`, `SubagentStop` or `TaskCompleted` hook, or a plugin's
  `UserPromptSubmit` hook, that exits 2 with a "file is missing" stderr (such as
  `No such file or directory`) is a non-blocking error. The SDK's line carries the
  handler's message, so a `"closed"` entry whose handler fails with such a message
  does not block on those events.
- Exit 1 with nothing on stdout is a non-blocking error: the action goes ahead with a
  `<hook name> hook error` notice carrying stderr, unless the hook is configured with
  `"onFailure": "block"` (2.1.295 or later), which makes it act like exit 2.
- Exit 2 on `PreCompact` blocks the compaction (executed on 2.1.332, Linux x64,
  [above](#precompact-compaction-instructions)); on `PostToolBatch` it stops the agentic
  loop (not executed).
- Exit 2 acts on more events ("Exit code 2 behavior per event"): on `Stop` Claude keeps
  working instead of stopping, on `SubagentStop` the subagent does; it blocks
  `ConfigChange`, `TeammateIdle`, `TaskCompleted` and others. Claude cannot repair a hook
  that keeps failing on `Stop`, `SubagentStop`, `TeammateIdle` or `TaskCompleted`, which
  is why Claude Code's own `"onFailure": "block"` has no effect there; the SDK's exit 2
  does. On `WorktreeCreate` and `WorktreeRemove` any non-zero exit, 1 included, fails the
  operation.
- So an entry that serves only `PreToolUse` or `UserPromptSubmit` and guards them picks
  `main({ onFailure: "closed" })`, or the hook `"onFailure": "block"`; an entry that
  serves any other event keeps `"open"` (give the guard its own entry). Decisions
  themselves go as JSON with exit 0.

## Windows: the dot-sourced polyglot

Decided on 2026-11-27 (agent-bun-runtime ADR 0010): a Claude Code hook that must run on
Windows uses **shell form** (no `args`) and dot-sources `bootstrap/getty-bun.cmd`, which
`getty-bun-install` copies unchanged next to the two starters. The polyglot holds no pin
and selects no version; it hands the call to `getty-bun.sh` or `getty-bun.ps1`. The line,
exactly:

```
. "${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.cmd" run dist/hook.js claude-code; exit $LASTEXITCODE
```

in `hooks/hooks.json`:

```json
{
  "type": "command",
  "command": ". \"${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.cmd\" run dist/hook.js claude-code; exit $LASTEXITCODE",
  "timeout": 600
}
```

`run-ready`, `ensure` and other entries take the same form. Documented ("Exec form and
shell form"): `hooks.json` has no per-OS field, so one entry must start everywhere; with
`args` a hook runs in exec form (since 2.1.139, source-checked, `anthropics/claude-code`
`4cc5e8b`, `CHANGELOG.md`), `command` resolved on `PATH` and spawned without a shell,
`${CLAUDE_PLUGIN_ROOT}` substituted into `command` and every `args` element; without
`args` in shell form: `sh -c` on Linux and macOS, Git Bash on Windows, PowerShell when Git
Bash is not installed (`"shell": "powershell"` selects it explicitly). So the line runs:

| Platform | Hook shell | Path to Bun |
|---|---|---|
| Linux, macOS | `sh -c` | the polyglot's shell part `exec`s `sh getty-bun.sh`; Bun runs under the hook shell's PID |
| Linux with dash as `/bin/sh` (Debian, Ubuntu) | `sh -c`, then `bash` | dash's `.` drops the arguments; the polyglot reads its shell's command line from `/proc/$$/cmdline` and runs the same line once more under `bash`, then as above. Needs `/proc`, `bash`, `xargs` and the polyglot call first in the line; otherwise exit 1 with one `getty-bun: ` line |
| Windows with Git Bash | Git Bash `sh` (bash) | shell part, `getty-bun.sh`, which forwards to `getty-bun.ps1` (forwarding executed in CI, scenario 11; under Claude Code 2.1.340 in `claude -p` executed, see Evidence) |
| Windows without Git Bash | PowerShell | PowerShell's `.` runs the `.cmd` through `cmd.exe`; its batch part runs `getty-bun.ps1` under Windows PowerShell 5.1 by absolute path with the Codex `commandWindows` flags and exits with its code |

- **Cost.** Without Git Bash a hook pays one PowerShell start more than Codex's
  `commandWindows` path: the hook's own PowerShell before the starter's. About 720 ms
  per PowerShell start on a desktop, measured by windows-developer (Claude Code 2.1.287,
  `docs/hook-start-windows.md` there) with `"shell": "powershell"` as a stand-in, since Git
  Bash could not be hidden. A measurement on a real desktop without Git Bash is pending
  on a windows-developer card. Per-hook cost of the starters over Bun alone, executed in
  agent-bun-runtime CI (`docs/hook-cost.md`, medians, Defender off: a lower bound): Linux
  `sh` 5–6 ms; Windows `powershell` 5.1 348–449 ms, `pwsh` 7 372–522 ms; Git Bash
  forwarding about 94 ms more than 5.1 direct.
- **The call comes first** in the line: the dash workaround reruns only a line that
  starts with `. `.
- **Quote** `"${CLAUDE_PLUGIN_ROOT}/..."`: one word with spaces in both shell families.
- **`; exit $LASTEXITCODE`** is for PowerShell, whose `-Command` turns every non-zero exit
  of a native last command into 1; without it a `"closed"` guard's exit 2 arrives as 1. A
  POSIX shell never reaches the tail (the polyglot `exec`s or exits). Limit: when
  PowerShell cannot find the polyglot, `$LASTEXITCODE` is unset and the line exits 0
  after PowerShell's error on stderr, so even a `"closed"` guard fails open there.
- **Entry arguments:** words that mean the same to `sh` and PowerShell; single-quote
  anything else. Keep `&`, `|`, `<`, `>`, `^` and `%` out of the line: on Windows
  `cmd.exe` reads the arguments. Keep `--%` and `-` arguments containing a blank out too:
  under a PowerShell hook shell `'--%'` was lost and `'-Command x'` split (executed,
  agent-bun-runtime CI 46031834399 and 46035250753); no lone `-`, nothing beginning with `-:`
  ([contract.md](contract.md), "Entry arguments pass through unchanged (from 0.2.0)").
- **Linux/macOS-only plugins** keep the `sh` lines of
  [the first section](#run-hooks-through-the-starter), shell or exec form. Exec form
  stays unusable on Windows: `command` must be a real `.exe`; `sh` is not on the PATH of
  a Claude Code started from PowerShell, and exec form on a `.cmd` fails with EINVAL
  (measured by windows-developer, 2.1.287).
- The codec itself is platform-independent and runs on the Windows CI legs.

Evidence:

- **Source-checked:** `bootstrap/getty-bun.cmd` and agent-bun-runtime
  `bootstrap/README.md`, "Polyglot", for every row of the table.
- **Executed in agent-bun-runtime's suite, Linux shells:**
  `bootstrap/test/polyglot.test.ts` runs the line under `<sh> -c` without the host, the
  root already substituted (it contains a space) and every word single-quoted: stdin and
  stdout byte for byte, the entry's exit code, arguments beginning with `-`, a starter
  failure as exit 1 with one line. On 2026-11-27 with the harness Bun 1.4.5 on
  linux-x64: `sh` (dash), dash and bash passed (13 pass, 7 skip: BusyBox sh and zsh not
  installed on that machine); with BusyBox 1.37.0 and zsh 5.9 installed all 20 passed
  (`bootstrap/README.md`). The PowerShell `exit` tail, run by the windows worker with
  pwsh 7.7.0 on Linux: `sh -c 'exit 2'` as last command gave 1, with the tail 2.
- **Executed in CI 46031834399 and 46035250753, Windows:** the same test with PowerShell 5.1, PowerShell 7
  and Git Bash as the hook shell, plus `cmd.exe /d /c` on the `.cmd`: stdin and stdout byte
  for byte and the entry's exit code passed in all; the `-` arguments passed under Git
  Bash, while under both PowerShells `'--%'` was lost and `'-Command x'` arrived split
  (Entry arguments, above).
- **Executed in CI 46035250753, macOS** (the arm64 and x64 scenario legs): `/bin/sh`,
  `/bin/bash` 3.2 and zsh as the hook shell passed stdin and stdout byte for byte with
  exit 7, the dash arguments, exit 2 and 7 unchanged, a run without `CLAUDE_PLUGIN_ROOT`
  and a starter failure as exit 1; dash, which has no `/proc` to re-run the line under
  bash there, failed with one `getty-bun: ` line and exit 1, as documented. A zsh row
  would skip if no zsh were found; macOS ships `/bin/zsh`.
- **Not checked:** exit 2 through the PowerShell `; exit $LASTEXITCODE` tail on Windows,
  and a host that keeps stdin open through the polyglot.
- **Executed by windows-developer** (Claude Code 2.1.287): a dot-sourced `.cmd`
  polyglot of this kind starts in shell form (probes q6, r6); not this file, and not its
  Linux side.
- **Executed under Claude Code 2.1.340 in `claude -p` on Windows with Git Bash** (the
  Windows test machine, 2026-12-09, card `agent-bun-runtime k89`): a shell-form hook
  through this polyglot ran as bash, `sh`, PowerShell, Bun, the forwarding starting
  Windows PowerShell 5.1.26100, with the 0.3.3 starter as with 0.3.2. What the host
  ended on a hook timeout and which detached children outlived a normal end:
  [dependencies-and-execution.md](dependencies-and-execution.md), "Detached long-lived
  child processes". An interactive session: not checked. Details: agent-bun-runtime
  `bootstrap/README.md`, "Polyglot" and "Bun ends with the starter (k13)".
- **Executed under Claude Code 2.1.340 in `claude -p` on Linux x64** (Debian 13,
  2026-12-09, card `agent-bun-runtime k97`): the hooks of skilletor and thinktwice through
  this line reached the model. Which shell Claude Code ran the line under, and so whether
  the dash re-run was taken, is not recorded. An interactive session and macOS: not
  checked.
- **Source-checked** (a string search of the Claude Code 2.1.341 binary, not executed):
  its built-in Git Bash candidates are `C:\Program Files\Git\bin\bash.exe` and the
  `Program Files (x86)` counterpart, Git's `bin\bash.exe` wrapper.
- **Not checked:** that Claude Code substitutes `${CLAUDE_PLUGIN_ROOT}` into the line
  before PowerShell parses it (else PowerShell reads its own, empty variable and the line
  exits 0 as above); how Claude Code hands the line to PowerShell; the exit tail under a
  real host; whether Claude Code's `sh -c` on Linux has exactly the shape the dash
  workaround needs (`<sh> -c '<line>'`, no extra arguments, nothing before the dot): the
  line ran on Linux (above), but the shell that ran it is not recorded;
  Windows without Git for Windows at all.

## MCP servers

A plugin's MCP server runs through the starter as a long-lived stdio server
([contract.md](contract.md), "Long-lived stdio server"; 0.2.0), started by `run-mcp`, not
by `run` or `run-ready`. Two declarations belong together. The server, in `.mcp.json` at
the plugin root, Linux and macOS:

```json
{
  "mcpServers": {
    "example": {
      "command": "sh",
      "args": ["${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh", "run-mcp", "dist/server.js", "claude-code"]
    }
  }
}
```

or a wrapper of the plugin's own that ends in `exec sh .../getty-bun.sh run-mcp
dist/server.js claude-code`; and the install, a `SessionStart` command hook in
`hooks/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command",
        "command": "sh \"${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh\" ensure",
        "timeout": 600 } ] }
    ]
  }
}
```

Shapes documented (plugins reference: `.mcp.json`, `${CLAUDE_PLUGIN_ROOT}` substituted), not
executed under Claude Code with this starter. **Session 1 has the real server only if the
`ensure` install finishes within `run-mcp`'s wait** (default 20 s); otherwise the starter's
stub answers in session 1, without tools, and the next session starts the real server.

**How Claude Code starts an MCP server.** Hub-observed, Claude Code 2.1.332, Linux x64,
with isolated `HOME`, `CLAUDE_CONFIG_DIR` and XDG directories and `claude -p` without a
login: the agent-developer probe `docs/2026-11-27-claude-code-mcp-sperre.md` (a probe
plugin, not this starter) and agent-irc's live check K9 (agent-irc with the 0.1.0
starter).

- **Start timeout 30 000 ms** (debug log: `Starting connection with timeout of 30000ms`).
  `MCP_TIMEOUT` in Claude Code's environment changes it (K9: with 90000 a 65 s install
  connected after 66.8 s); the plugin cannot set it.
- **The handshake opens with `server/discover`**, string id `"server-discover-probe-1"`,
  protocol `2026-07-28`. A server that does not answer it hangs the start; after an
  answer (an error `-32601` or `result: {}` is enough) the same process gets `initialize`
  (protocol `2025-11-25`), `notifications/initialized` and `tools/list`. So every message
  with an `id` needs a response, and an `id` can be a string.
- **The MCP start runs in parallel to `SessionStart`**: with a `SessionStart` hook that
  slept 5 s, the server started 0.7 ms after the hook, not after its end. A `SessionStart`
  `ensure` therefore never has the slot in place before the first MCP start. That was
  under `-p`; whether an interactive session waits for `SessionStart` is not checked.
- **No reconnect** in the running session, not even after an install by hand (K9).
- **The block.** Any end of the server before `initialize` completes, the start timeout
  as much as a quick exit, with exit 0 as with exit 1, makes Claude Code write an entry to
  `mcp-needs-auth-cache.json` and not start that server for about 15 minutes (an entry
  dated 14 minutes back still blocked, at 16 the server started; K9 saw the same). The
  first successful connect clears the entry. A changed server line (in the probe: `args`)
  is not blocked; whether a plugin update counts as changed through its new
  `${CLAUDE_PLUGIN_ROOT}` alone is not checked.
- **`mcp_tool` hooks wait 5 s** for a server that is still starting, then are skipped
  (`skipped — MCP server not connected`); in K9 the first `UserPromptSubmit` and the next
  event were lost that way. Against a server without tools, a `tools/call` answered with
  `-32601` is a non-blocking hook error (`Method not found`; the prompt went ahead), one
  answered with `{"content":[]}` is no error.

**What `run-mcp` does** (0.2.0, as specified in agent-bun-runtime `docs/plan.md`, "Rework
after the hub review"; starter side executed, `bootstrap/test/run-mcp.test.ts`, locally on
Linux `sh` and in agent-bun-runtime CI 46055182446 (pre-rebase `dce4797`, now `f3d83b0` on main), 23 of 23 jobs green, on
linux-x64, linux-arm64, `macos-15` and `macos-15-intel` under `sh`: `ready` execs under the
same PID, the wait with a concurrent `ensure`, the stub transcript with `server/discover`,
signals, the fallback causes, a missing entry file that gets the stub; not run under Claude
Code, the hub's live probe follows):

- **Slot `ready`:** exactly `run`. Bun replaces the starter by `exec` under the same PID,
  so the host's signals and end of input reach the server and its exit code passes
  through; stdout is the protocol only, every starter message goes to stderr (for `run`
  executed, `bootstrap/test/stdio-server.test.ts`, Linux `sh`). The slot is shared: if
  another consumer has installed the same pin, the server is on this path at once.
- **Slot `missing`:** `run-mcp` installs nothing itself (no lock, no download). It waits
  for the slot the `SessionStart` `ensure` is installing, at most `GETTY_BUN_MCP_WAIT`
  seconds (whole number, default 20, below the 30 s start timeout), and `exec`s as above
  once the slot is ready. Raise the wait only together with `MCP_TIMEOUT`, and keep it
  below.
- **Every other case** (still missing after the wait, `mismatch`, an invalid setting, a
  missing or broken pin, an unsupported platform, no entry): one `getty-bun: ` line with
  the reason on stderr, then the starter becomes a **stub server** without Bun. It answers
  every message with an `id`, `server/discover` included: `initialize` without tools and
  with `instructions` naming the reason and that the server is there from the next
  session, `tools/list` empty, `tools/call` `{"content": []}`, `ping` `{}`, anything else
  `-32601`. It stays until end of input or a signal. It never ends before `initialize`,
  so Claude Code connects and sets no block.
- **So in session 1** the server's tools are missing unless the install made the wait,
  `mcp_tool` hooks against the stub do nothing and report no error, and the next session
  starts the real server. While `run-mcp` waits, nothing has answered `initialize`: an
  `mcp_tool` hook in that time is skipped after 5 s.
- **The entry answers `initialize` before anything that can fail.** The block hits a Bun
  entry just as it hits the starter: a server that throws, exits or hangs before the
  handshake, on a bad config or an unreachable backend, is off for about 15 minutes. Do
  that work after `initialize` and report its failures through the protocol.
- **No starter call on `SessionEnd`** (above): its 1.5 s budget is too short.
- **No SDK dependency** is needed for such an entry until the SDK has MCP (phase 5).
- **Windows is not covered.** An MCP server has no shell form, so the polyglot cannot
  start it, and exec form on a `.cmd` fails with EINVAL (measured by windows-developer,
  2.1.287); `getty-bun.ps1 run-mcp` fails with one `getty-bun: ` line, exit 1 (executed,
  CI 46055182446 on `windows-latest` under `powershell` and `pwsh`). A plugin
  keeps its server off on Windows (agent-irc keeps its `mcpoff` launcher there); a Windows
  MCP launcher is later (agent-bun-runtime `k13`). The job object that ends Bun with the
  starter's PowerShell shipped in 0.3.3 ([paths-platforms.md](paths-platforms.md),
  "Quoting and process start").

## Optional repair hint

The setup skill is for repair and diagnosis, not installation. Where the target supports
native mods, a small mod may point the agent to it without requiring Bun. A mod uses
`.claude-plugin/plugin.json`, `hooks/hooks.json` with `"modules": ["./register.js"]`, and a
module exporting `register(on, options)`; the module path is relative to
`hooks/hooks.json`. [Mods reference](https://code.claude.com/docs/en/plugins/mods/reference)

```javascript
/** @type {import("claude-code").Register} */
export const register = (on) => {
  on("prompt.context", async ($, event, next) => {
    const base = await next(event);
    const name = `${$.plugin.name}:getty-bun-repair`;
    return {
      ...base,
      blocks: [
        ...base.blocks.filter((block) => block.name !== name),
        {
          name,
          text:
            `This plugin's hooks install and run the shared, pinned Bun. ` +
            `If they report a getty-bun failure or stay silent, read ` +
            `${$.plugin.root}/skills/setup/SKILL.md to diagnose and repair within ` +
            `the current session's authorization. This is guidance, ` +
            `not a report that the runtime is ready.`,
        },
      ],
    };
  });
};
```

Checked against `Register`, `CoreEngineInterface.plugin`, `Events['prompt.context']` and
`PromptContextResult` in the
[published declarations at fa0dece](https://github.com/anthropics/claude-code/blob/fa0dece70669a54b3104c618de9eebaaa78af19f/mods/types/claude-code.d.ts)
(source-checked); **it has not run in a Claude Code client.** `prompt.context` is cached;
a block already sent is no live status channel, so keep the text conditional.

## Review activation and validate

Respect workspace trust and the client's hook controls. After editing manifests or hook
code, follow the client's supported reload flow and inspect which definition is active; a
file write alone does not prove activation.

Validate with isolated `HOME` and `GETTY_HOME` and exercise: Bun absent (the first
`SessionStart` installs); two simultaneous sessions (one download, both run); a lock wait
that runs out (clear stderr, no partial slot); a wrong `bun` on PATH (ignored); a
mismatching slot (fails closed); a plugin path with spaces; hook stdout byte for byte; each
effect arriving in the client; exit 1 and 2 as documented above. Record the client version
and results; do not promote the hook shape to a tested adapter without those observations.
Windows checks go as cards to the windows-developer board.
