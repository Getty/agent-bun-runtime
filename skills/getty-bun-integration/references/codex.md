# Codex adapter

Codex is served by the codec `@getty/agent-bun-runtime/codex` and the starters (`command`
plus `commandWindows`). Facts from the Codex documentation are marked **documented, not
executed**; facts read in the Codex source are **source-checked** at openai/codex
`3f65e9f` unless a passage names another commit or tag. Codex 0.153.4 in `codex exec` ran
the hooks of skilletor and loadguard through the 0.3.3 starters on the Codex codec, and
agent-irc's `mcp_tool` hooks (executed, 2026-12-09, Linux x64, isolated `HOME`,
`CODEX_HOME` and `GETTY_HOME`, hook trust set through the app-server's
`config/batchWrite`; card `agent-bun-runtime k97`). Those are host runs outside the
phase 3a gate, which asks for briefing on real Codex with a subagent receiving its skills,
plus a Windows card; agent-bun-runtime has not recorded that gate as passed. Not run: Codex
on Windows (the `commandWindows` line), an interactive Codex session. Read
[contract.md](contract.md) for the `package.json` requirement and the starter interface,
[sdk.md](sdk.md) for the entry.

## Contents

- [Run hooks through the starter](#run-hooks-through-the-starter)
- [Hook facts that shape the adapter](#hook-facts-that-shape-the-adapter)
- [What the codec delivers](#what-the-codec-delivers)
- [Exit codes in Codex](#exit-codes-in-codex)
- [Start an MCP server under Codex](#start-an-mcp-server-under-codex)
- [Review trust and activation](#review-trust-and-activation)
- [Setup skill and onboarding](#setup-skill-and-onboarding)
- [Distribution surfaces](#distribution-surfaces)
- [Validate the integration](#validate-the-integration)

## Run hooks through the starter

Each Bun-dependent hook carries a POSIX `command` and a Windows `commandWindows`. Shape
source-checked; the POSIX `command` line executed under Codex on Linux x64: 0.153.4 ran
loadguard's line of this shape (card `agent-bun-runtime k97`), 0.175.0 this shape with an
entry bundled from the Codex codec (card `agent-bun-runtime k96`). The `commandWindows`
line has not run under Codex:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "sh \"${PLUGIN_ROOT}/bootstrap/getty-bun.sh\" run dist/hook.js codex",
            "commandWindows": "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"${PLUGIN_ROOT}\\bootstrap\\getty-bun.ps1\" run dist/hook.js codex",
            "timeout": 600
          }
        ]
      }
    ]
  }
}
```

- **A hook file of its own when the plugin also serves Claude Code.** Both hosts read
  `hooks/hooks.json` by default, and Claude Code, which has no `commandWindows`, always
  reads it. So `hooks/hooks.json` holds the Claude Code hooks, and the Codex hooks live in
  another file (for example `hooks/codex-hooks.json`) that the `hooks` entry of the Codex
  manifest names; that entry replaces the default file (source-checked,
  `codex-rs/core-plugins/src/loader.rs:1178-1235`; which manifest file Codex reads it from
  is not traced).
- The trailing `codex` is the entry's own argument naming the host, for an entry that
  serves both hosts ([sdk.md](sdk.md), "The entry"). An entry built for Codex alone needs
  none.
- The starters sit in `bootstrap/`; the consumer root is the parent of that directory, and
  the entry, the committed bundle, is relative to it.
- Codex replaces `${PLUGIN_ROOT}` (likewise `${CLAUDE_PLUGIN_ROOT}`, `${PLUGIN_DATA}`,
  `${CLAUDE_PLUGIN_DATA}`) **textually** in the command string before a shell sees it
  (source-checked, `codex-rs/hooks/src/engine/discovery.rs:747-749`); the variables are
  also set in the hook environment. On Windows it takes `commandWindows`, else `command`.
- The shell: Codex runs either line in the session shell of the turn environment, without
  login: `-c` for zsh, bash and sh, `-NoProfile -Command <line>` for PowerShell
  (source-checked, `codex-rs/core/src/session/mod.rs:6477-6483`,
  `codex-rs/core/src/shell.rs:24-31`). On Windows that shell is by default PowerShell
  (`pwsh`, else `powershell.exe`). Only without a single local turn environment
  (`codex-rs/core/src/environment_selection.rs:1537-1548`) does it fall back to `$SHELL`
  (else `/bin/sh`) with `-lc`, a login shell, or on Windows to `%COMSPEC%` (else `cmd.exe`)
  with `/C` (`codex-rs/hooks/src/engine/command_runner.rs:456-466`). There is no exec form.
  Still open: which shell a real session uses and whether it reads startup files (zsh
  reads `.zshenv` without login too); the Linux runs of k96 and k97 did not record the
  shell. In those runs nothing landed on stdout ahead of the hook JSON: Codex 0.175.0
  parsed every codec output (k96, below). A user's startup files may still write there;
  not checked.
- Write `"${PLUGIN_ROOT}"` inside double quotes in both lines: the substituted Windows
  path carries backslashes and may carry spaces. Keep `commandWindows` valid in
  PowerShell and in `cmd` alike: a bare `powershell.exe`, double-quoted path arguments, no
  `&`, `$env:` or `%VAR%`. Derived: a plugin root containing `"`, `$` or `` ` `` (and `%`
  under `cmd`) breaks the quoting before the starter runs; it belongs in the path tests.
- Under the default session shell a Windows hook starts PowerShell twice: the session
  shell, then the starter's `powershell.exe`. Executed in agent-bun-runtime CI as a
  stand-in, not under Codex (`docs/hook-cost.md`, row "Codex nesting"; runs 45572032454,
  45579886904, 45589361806): 501–661 ms per hook with 5.1 inside, 550–785 ms with 7
  inside (medians of 10 calls per run), before the entry's own work. Defender real-time
  protection was off: a lower bound for desktops, where windows-developer measured about
  720 ms per PowerShell start.
- The `timeout` value is illustrative; keep it above `GETTY_BUN_LOCK_WAIT` (default 300 s)
  plus one download. No hook needs a Bun on PATH, and no separate install hook exists: the
  first hook after a plugin install or update installs.
- **Hot hooks take `run-ready`** (0.2.0). A hook on every tool call or prompt (a guard on
  `PreToolUse` or `UserPromptSubmit`) needs a timeout of a few seconds, too short for a
  first install. It calls `run-ready` in both lines and leaves the install to
  `SessionStart` (`run`, or `ensure` when that entry has nothing to say, timeout 600):

  ```json
  "command": "sh \"${PLUGIN_ROOT}/bootstrap/getty-bun.sh\" run-ready dist/guard.js codex",
  "commandWindows": "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"${PLUGIN_ROOT}\\bootstrap\\getty-bun.ps1\" run-ready dist/guard.js codex",
  "timeout": 5
  ```

  With a `ready` slot `run-ready` is exactly `run`; with a `missing` slot (also one that
  `SessionStart` is still installing) it exits 0, writes nothing to stdout and one
  `getty-bun: ... run-ready skipped <entry>` line to stderr, and installs nothing
  ([contract.md](contract.md), "Starter interface"; starter side executed,
  `bootstrap/test/run-ready.test.ts`, Linux `sh`). On exit 0 Codex's event parsers read no
  stderr, and an empty stdout records nothing (source-checked at `3d2ee51`, `rust-v0.153.4`:
  `codex-rs/hooks/src/events/pre_tool_use.rs:213-216`, `user_prompt_submit.rs:158-160`,
  `post_tool_use.rs:189-191`, `session_start.rs:242-244`), so the tool call or prompt goes
  ahead. Matching hooks launch concurrently (below), so the first calls of a fresh session
  may meet a `missing` slot. A guard that must block while Bun is absent keeps `run` with
  a timeout above the lock wait plus one download. 5 s is an example, not a measured bound.
- **Silent guards:** `main({ onFailure: "silent" })` (0.2.0, [sdk.md](sdk.md)) ends every
  SDK failure with exit 0, nothing on stdout and the one `agent-bun-runtime: <CODE>:
  <message>` line on stderr. To Codex that is the same hook without an effect as above:
  no "hook exited with code N", nothing blocked (source-checked, same lines; not executed).
  `"open"` (exit 1) shows the failure and goes on; `"closed"` blocks (below).
- **Entry arguments beginning with `-`** (0.2.0) reach the entry unchanged through
  `commandWindows` too, although `getty-bun.ps1` runs under `-File`: `-x`, `-x:foo`, `--`,
  `--%`, `-File`, `--name`, `--name=value` ([contract.md](contract.md), "Starter
  interface"). Exceptions: a lone `--` directly after the entry, which Bun itself
  consumes, with or without a starter
  (executed against a raw Bun 1.4.5, `bootstrap/test/entry-args.test.ts`, Linux `sh`);
  and a lone `-` or anything beginning with `-:`, which `-File` can reject before the
  starter runs (exit 1; Windows PowerShell 5.1 rejected a lone `-`, CI 46027293350,
  46031834399 and 46035250753; `-:foo` failed pwsh 7 and passed 5.1, CI 46031834399 and
  46035250753; all executed, called directly, not through `commandWindows`). The `-File`
  path passed the rest of the list on the Windows CI legs of that test (CI 46031834399
  and 46035250753; `--name`, `--name=value` and `--name=a:b` added, CI 46055182446); the
  `commandWindows` line itself in a PowerShell session: not checked.

## Hook facts that shape the adapter

All documented, not executed, except where a row says so ([Hooks](https://learn.chatgpt.com/docs/hooks.md)):

| Fact | Consequence |
| --- | --- |
| `command` and `mcp_tool` handlers are supported; `prompt` and `agent` are parsed but skipped. Exception, executed by K9 (agent-irc live check, 2026-11-27, Codex 0.148.0, Linux): 0.148.0 skips every `mcp_tool` hook (`MCP invocation is not available yet`); later versions not executed. | The starter is a `command` handler; an `mcp_tool` hook needs no codec, but does not run on Codex 0.148.0. |
| `commandWindows` is an optional Windows-only command override. | Windows gets the PowerShell starter line. |
| Plugin hook commands receive `PLUGIN_ROOT` and `PLUGIN_DATA`; Codex also sets `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA` for compatibility. | Locate the starter from the plugin root; never infer the host from these variables. |
| Commands run with the session `cwd` as working directory. | The starter derives the consumer root from its own path; the entry sees the project as `location.processCwd`. |
| Multiple matching command hooks for the same event launch concurrently. | Concurrent first hooks wait on the starter's lock; order is no barrier. |
| `timeout` is in seconds; 600 by default for most hooks; `SessionEnd` and `Interrupt` default to 1 s, at most 3 s. | Never put a possibly installing starter call on `SessionEnd` or `Interrupt`. |

## What the codec delivers

Source-checked against `3f65e9f`, with file and line in agent-bun-runtime `src/codex.ts`;
the release's `docs/sdk.md`, "The Codex codec", has the table with the exact stdout.

Executed with codex-cli 0.175.0 and 0.153.4 on Linux x64 (2026-12-10, isolated `HOME`,
`CODEX_HOME` and `GETTY_HOME`, a mock Responses endpoint, starters rendered from
agent-bun-runtime and an entry bundled from `src/codex.ts`; card `agent-bun-runtime k96`):
0.175.0 accepted every codec output it was given: `SessionStart` `add-context` plus
`notify-user`, `UserPromptSubmit` `add-context`, `PreToolUse` `deny` with its reason plus
`add-context` (the tool did not run) and `add-context` alone, `PostToolUse` `add-context`
plus `notify-user`, `Stop` `no-decision`. On 0.153.4 only `codex exec --json` turns ran,
without hook statuses: there every context reached the next model request and the `deny`
blocked the call, which a rejected output would not have done; the `notify-user` warning
was observed on 0.175.0 only. The real inputs of
`SessionStart`, `UserPromptSubmit`, `PreToolUse` and `PostToolUse` carry exactly the keys,
in the same order, as agent-bun-runtime's `test/fixtures/codex/input/`, the same on both
versions. Where the context lands in the next model request, on both versions:
`SessionStart` as a developer message before the user prompt, `UserPromptSubmit` right
after the user message, `PreToolUse` and `PostToolUse` between the tool's call and its
output, the `PostToolUse` context after the `PreToolUse` one (all executed, k96; for
`PostToolUse` source-checked too, `codex-rs/core/src/tools/registry.rs:1268-1291` at
`rust-v0.175.0`).

- Events with rules: `SessionStart`, `SubagentStart`, `UserPromptSubmit`, `PreToolUse`,
  `PostToolUse`. Any other event decodes generically and encodes only `no-decision`.
- `add-context` at `session-start-input`, `subagent-input` (the subagent's thread only),
  `prompt-input`, `tool-result` (`PreToolUse` and `PostToolUse`). On `PreToolUse` it
  tells the model something without deciding, alone or in the same output beside a
  `deny` or a `tool-input` (executed through the codec on codex-cli 0.153.4, Linux x64:
  the context reached the model in all three). Codex spills context above about
  2,500 approximate tokens to a file with only a preview in the model context
  (`codex-rs/hooks/src/output_spill.rs:13,65-92`).
- `PreToolUse`: Codex can **deny**, not allow or ask: `tool-permission` `allow` or `ask`,
  and a `deny` reason that is only white space, are `HOOK_EFFECT_UNSUPPORTED`.
  `tool-input` is written as `permissionDecision: "allow"` plus `updatedInput`, which in
  Codex rewrites the call and grants nothing; the tool's own approval still runs. For
  `Bash` and `apply_patch` the new input must be exactly `{ "command": <string> }`.
  `tool-permission` and `tool-input` together are unsupported.
- `notify-user` is a top-level `systemMessage`, shown as a warning under the hook's line
  in the TUI, also beside another effect.
- Unknown keys in hook output make Codex reject the whole JSON
  (`codex-rs/hooks/src/schema.rs:385-425`; still so at `rust-v0.175.0`,
  `schema.rs:90`, `:130`, `:145`, `:231`, `:244`, `:413-475`); the codec writes only known
  keys. Stdout that begins with `{` or `[` but does not parse fails the hook; other text
  becomes plain context (`session_start.rs:240-313`): keep handlers off stdout.

## Exit codes in Codex

Source-checked at openai/codex `e238de1` (`rust-v0.175.0`); every line range in this
section is at that tag unless a passage names another tag. The rules were first read at
`3f65e9f` and are unchanged in substance there. Executed where a passage cites card
`agent-bun-runtime k96` (codex-cli 0.175.0, Linux x64, 2026-12-10; the starter failing
with exit 1 and its `getty-bun: ` line); exit 2 is not executed.

- **Start hooks** (`SessionStart`, `SubagentStart`): every non-zero exit, 2 included,
  fails the hook ("hook exited with code N"), and stdout and stderr are discarded, so the
  SDK's stderr line is not shown (`codex-rs/hooks/src/events/session_start.rs:316-330` at
  `rust-v0.175.0`). The turn stops only when the hook is configured with
  `onFailure: "block"` (Codex 0.173.0 or later; part of the definition hash, so adding it
  asks for a new review, `discovery.rs:729-738` at `rust-v0.175.0`) and runs synchronously
  (`codex-rs/hooks/src/events/common.rs:74-90`, `codex-rs/hooks/src/engine/mod.rs:245-255`,
  `session_start.rs:345-348`, at `rust-v0.175.0`). Executed (k96): a blocked
  `SessionStart` stopped the turn.
- **`UserPromptSubmit`, `PreToolUse`, `PostToolUse`:** exit 2 with non-empty stderr blocks
  the prompt or the tool call, stderr trimmed as the reason
  (`codex-rs/hooks/src/events/user_prompt_submit.rs:229-245`, `pre_tool_use.rs:284-300`,
  at `rust-v0.175.0`); on `PostToolUse` it rejects the result as feedback to the model, the
  tool has already run (`post_tool_use.rs:272-288` at `rust-v0.175.0`). The SDK's one line
  is never empty, so an entry with `main({ onFailure: "closed" })` blocks there when it
  fails.
- **`Stop`, `SubagentStop`:** exit 2 with non-empty stderr blocks the stop and the
  stderr becomes the continuation prompt: Codex keeps working with the SDK's error line as
  its prompt (`stop.rs:330-355`, `codex-rs/core/src/session/turn.rs:889-906`, at
  `rust-v0.175.0`); a failure that persists repeats at every stop (derived). On
  `PermissionRequest` exit 2 denies (`permission_request.rs:263-278` at `rust-v0.175.0`);
  on `PreCompact` and `PostCompact` it is a plain failure (`compact.rs:318-325` at
  `rust-v0.175.0`). So `"closed"` only on entries that serve nothing but `PreToolUse` or
  `UserPromptSubmit`.
- **Exit 1** fails the hook and Codex goes on (`pre_tool_use.rs:301-321`,
  `common.rs:74-90`, at `rust-v0.175.0`). Executed (k96): status `failed`, the entry
  "hook exited with code 1", the turn continued. An async hook (`"async": true`) can apply
  neither exit 2 nor a decision (`codex-rs/hooks/src/engine/mod.rs:228-243` at
  `rust-v0.175.0`).
- **The `getty-bun: ` line is lost.** On most events Codex keeps a failing hook's stderr
  only as an exit-2 reason. Executed (k96): on exit 1 the starter's line never reached the
  user on any event the probe ran. The source makes an exception for `PreCompact`,
  `PostCompact` and `SessionEnd`, which show the trimmed stderr as the error
  (`compact.rs:318-325`, `session_end.rs:110-117` at `rust-v0.175.0`; not executed). How
  a failure shows (k96): `codex exec --json` has no hook events at all; plain
  `codex exec` on 0.175.0 prints `hook: <Event> Failed` on stderr for a failed hook and
  `hook: PreToolUse Blocked` for a blocked one; the TUI: not checked. A diagnosis
  therefore runs the hook line by hand or reads the starter's `status`, not Codex's
  output.

**Codex's `onFailure: "block"`** is a key of the hook in the hooks file, not the SDK's
`main({ onFailure })`. On a failed synchronous run (exit 1, a timeout, a trust error) it
applies the event's block (`common.rs:74-90`, `engine/mod.rs:245-255` at
`rust-v0.175.0`). Executed on 0.175.0 (k96), starter exit 1:

- `UserPromptSubmit` and `SessionStart`: blocked, the turn stopped.
- `PreToolUse`: blocked, the tool did not run. Codex hands the model every `PreToolUse`
  block reason in one of two forms, the reason's trailing period trimmed
  (`codex-rs/core/src/hook_runtime.rs:294-307`):
  - `Bash` and `apply_patch` with a string `command`:
    `Command blocked by PreToolUse hook: <reason>. Command: <command>`; executed with a
    codec `deny` reason (k96).
  - Any other tool: `Tool call blocked by PreToolUse hook: <reason>. Tool: <name>`.

  For `onFailure` the reason is Codex's own "PreToolUse hook failed. This hook is
  configured to block continuation on failure." (`engine/mod.rs:245-255`), set as
  `block_reason` like a `deny` (`pre_tool_use.rs:318-321`); that it reaches the model in
  these forms is source-derived, not executed.
- `Stop`: **an endless loop.** Each blocked stop became a continuation prompt with a new
  model request, and the next stop failed again: 335 continuations in 120 s until a
  timeout killed Codex. The block reason is the continuation (`stop.rs:374-378`), and
  Codex sets no limit; `stop_hook_active` only reaches the next hook's input
  (`turn.rs:889-906`).
  `SubagentStop` runs through the same code (source-checked; not executed).
- Codex 0.153.4 ignores the key silently: its hook handler has no `onFailure` field and
  does not reject unknown keys (`codex-rs/config/src/hook_config.rs:161-185` at
  `rust-v0.153.4`; executed, k96), so the hook fails open there.

**Never put `onFailure: "block"` on a `Stop` or `SubagentStop` hook.** Use it only where a
block ends something: `UserPromptSubmit`, `PreToolUse`, a start hook. Remember that a trust
error counts as a failure: after every plugin update such a hook blocks its event until the
user reviews it again ([Review trust and activation](#review-trust-and-activation)).

## Start an MCP server under Codex

A plugin's MCP server can run through the starter as a long-lived stdio server
([contract.md](contract.md), "Long-lived stdio server"; 0.2.0). Under Codex the hook
facts above do not carry over: an MCP server is not a hook. Source-checked at
openai/codex `3d2ee51` (`rust-v0.153.4`, the version of the phase 3a briefing), unchanged
in substance at `57b493a` (main, 2026-11-27); file and line below are from `3d2ee51`.

- **No plugin root.** For a plugin with the Codex manifest `.codex-plugin/plugin.json`,
  Codex substitutes nothing in its MCP declaration: `${PLUGIN_ROOT}` and
  `${CLAUDE_PLUGIN_ROOT}` arrive verbatim, no variable names the plugin root, and the
  server starts in the session's working directory. Executed by agent-irc (live,
  2026-09-05; its `CLAUDE.md`, "Codex substitutes nothing"). In the source the
  declaration is read as a plain server config; the one rewrite is a relative `cwd`,
  joined to the plugin root (`codex-rs/codex-mcp/src/plugin_config.rs:281-288`).
- **No `CODEX_HOME`, no `GETTY_HOME`.** Codex starts the server with a cleared
  environment: on POSIX only `HOME`, `LOGNAME`, `PATH`, `SHELL`, `USER`,
  `__CF_USER_TEXT_ENCODING`, `LANG`, `LC_ALL`, `TERM`, `TMPDIR` and `TZ` pass, plus the
  declaration's `env` and the variables it names in `env_vars`
  (`codex-rs/rmcp-client/src/utils.rs:16-59,163-175`,
  `codex-rs/rmcp-client/src/stdio_server_launcher.rs:269-279`). Hooks, by contrast, get
  the session's environment snapshot
  (`codex-rs/hooks/src/engine/command_runner.rs:420-424`).
  For `CODEX_HOME` executed by agent-irc (live, 2026-09-08, Codex 0.154.0-alpha.6: a
  session under an isolated `CODEX_HOME` started the server copy from `~/.codex`). For
  `GETTY_HOME` and `GETTY_BUN_MIRROR` executed by agent-irc K9 (hub, 2026-11-27, Codex
  0.148.0, Linux): both were set for Codex and neither reached the server, so its
  starter used `~/.getty` and downloaded from github.com. The other `GETTY_BUN_*`
  variables follow from the same source, not executed.
- **Codex's own environment reaches the server only by name.** `env_vars` names
  variables whose values Codex copies from its own environment; a variable Codex has but
  the declaration does not name never arrives, and one the declaration names but Codex
  lacks is skipped (`codex-rs/rmcp-client/src/utils.rs:16-26`; a plugin declaration
  parses `env_vars` into the same server config,
  `codex-rs/codex-mcp/src/plugin_config.rs:156-157`). Source-checked. This
  settles K9's L6, which has a mirror or a moved `GETTY_HOME` work under Codex if Codex's
  own environment has it: necessary, not sufficient; the declaration must also name
  it. So the server declaration carries `"env_vars": ["GETTY_HOME", "GETTY_BUN_MIRROR"]`
  (plan spec, 0.2.0 rework); without it the server's starter waits for a slot under
  `~/.getty` while the `SessionStart` hook installs into `$GETTY_HOME`. That `env_vars`
  in a plugin declaration passes them is source-checked, not executed.
- **Where the copies are.** An installed plugin lives under
  `<CODEX_HOME>/plugins/cache/<marketplace>/<plugin>/<version>/`; an update within one
  marketplace removes the older versions
  (`codex-rs/core-plugins/src/store.rs:26,131-138,699-705`).
- **Start timeout.** 30 s by default (`codex-rs/codex-mcp/src/rmcp_client.rs:98`);
  K9 saw `timed out handshaking with MCP server after 29.999999777s`, logged only at the
  end of the session. A plugin cannot raise it: in K9 (Codex 0.148.0)
  `startup_timeout_sec` took effect only through a user-level `[mcp_servers.<name>]`
  with its own `command` (a 45 s install then connected after 46.9 s); a `-c` override of
  the field alone was rejected. The source at `3d2ee51` parses `startup_timeout_sec` in a
  plugin declaration too (`codex-rs/config/src/mcp_types.rs:351,419`); whether a newer
  Codex honors it there is not executed.

So the consumer carries a locator: a `sh -c` one-liner in its Codex MCP declaration
(`.mcp.json` at the plugin root, or the file the Codex manifest's `mcpServers` names)
that finds the newest installed copy of its own starter and `exec`s it in the starter's
`run-mcp` mode (in `getty-bun.sh` from the 0.2.0 rework; executed locally on Linux `sh`
and on the POSIX legs of CI 46055182446, linux-x64, linux-arm64, macos-15 and
macos-15-intel, `bootstrap/test/run-mcp.test.ts`; not run under Codex). For a
plugin named `example`:

```json
{
  "mcpServers": {
    "example": {
      "command": "sh",
      "args": [
        "-c",
        "n=; for f in \"${CODEX_HOME:-$HOME/.codex}\"/plugins/cache/*/example/*/bootstrap/getty-bun.sh; do [ -f \"$f\" ] || continue; [ -z \"$n\" ] || [ \"$f\" -nt \"$n\" ] && n=$f; done; [ -n \"$n\" ] || { echo \"example: no installed copy under ${CODEX_HOME:-$HOME/.codex}/plugins/cache\" >&2; exit 1; }; exec sh \"$n\" run-mcp dist/server.js codex"
      ],
      "env_vars": ["GETTY_HOME", "GETTY_BUN_MIRROR"]
    }
  }
}
```

The starter finds the consumer root from its own path, so `dist/server.js` resolves
whatever the server's working directory is; the trailing `codex` is the entry's host
argument, as for hooks. The locator executed with a stub starter in a temporary tree, not
under Codex, when the line still read `run` (the mode word does not change the search):
dash, bash and busybox `sh` pick the newer of two copies across marketplaces; dash and
bash keep a `HOME` with a space intact; dash, with the JSON string as parsed and an
environment of `HOME` and `PATH` only, honors a set `CODEX_HOME` and exits 1 with the one
line on stderr when no copy exists. The `exec` chain (`sh -c` to `sh getty-bun.sh` to
Bun) keeps the PID Codex started: the first step executed with dash and a stub, the
starter's `exec` of Bun in `bootstrap/test/stdio-server.test.ts`. The pattern is
agent-irc's (its `python3 -c` bootstrap, verified live 2026-09-05), moved to `sh`.
Limits:

- **A non-default `CODEX_HOME` the server cannot see.** The locator searches
  `~/.codex`: it finds nothing and the server does not start, or it starts an older copy
  installed there, with that home's configuration (agent-irc, above). The same holds for
  `GETTY_HOME`: the server's starter uses `~/.getty` while the hooks use `$GETTY_HOME`,
  so the `ensure` below prepares another store than the one the server waits on
  (executed for `GETTY_HOME` and `GETTY_BUN_MIRROR` by K9, Codex 0.148.0; see above).
  The `env_vars` in the declaration above passes both when Codex itself has them;
  adding `"CODEX_HOME"` to it lets the locator search a non-default home too.
  Source-checked, not executed; a consumer checks it in a real run first.
- **Several cached copies.** The newest starter by modification time wins. Several copies
  exist when the plugin is installed from more than one marketplace (the first `*`);
  which one the user enabled is not visible to the locator.
- **No Windows way.** The declaration assumes `sh`; there is no `commandWindows` for MCP
  servers. agent-irc keeps its server off on Windows; a Windows MCP launcher is `k13`, not
  in 0.3.5. Declaring `gettyBun.platforms` without `windows` ([contract.md](contract.md),
  "Canonical consumer requirement") does not change that for `run-mcp`: on an undeclared
  platform `getty-bun.sh` serves its stub on POSIX, but on Windows `getty-bun.ps1 run-mcp`
  fails with exit 1 before it reads the pin (`k13`), and the Git Bash forwarding hands
  `run-mcp` to it before its own platforms check (source-checked, `bootstrap/getty-bun.ps1`
  and `bootstrap/getty-bun.sh`). The failure itself, through `-File` and through the
  forwarding (exit 1, nothing on stdout, one `getty-bun: ` line naming `k13`, nothing
  created under `GETTY_HOME`): executed on both Windows legs of CI 46055182446,
  `bootstrap/test/run-mcp.test.ts`, with a declared platform; not run under Codex.
- **stdout is the protocol only.** The starter writes its messages to stderr, also during
  a first install, and its exit code passes through (starter side executed,
  `bootstrap/test/stdio-server.test.ts`, Linux `sh`). Nothing in the locator writes to
  stdout.

**Install before the first start.** The server line uses `run-mcp`, never `run`: `run`
installs a missing slot itself, and a first download can outlast the 30 s start timeout.
`run-mcp` installs nothing. With a ready slot it `exec`s the entry as `run` does; with
a missing one it waits up to `GETTY_BUN_MCP_WAIT` seconds (default 20) for the
slot a `SessionStart` command hook installs with `ensure` (timeout 600):

```json
"command": "sh \"${PLUGIN_ROOT}/bootstrap/getty-bun.sh\" ensure",
"commandWindows": "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"${PLUGIN_ROOT}\\bootstrap\\getty-bun.ps1\" ensure",
"timeout": 600
```

So the first session after an install has the real server only if that `ensure` finishes
within the wait. Otherwise, and on every other failure (mismatch, invalid settings,
broken pin, unsupported platform), `run-mcp` writes one `getty-bun: ` line to stderr and
answers as a stub server without tools until the end of input. The starter side of this
paragraph is executed on Linux `sh` locally and on the POSIX legs of CI 46055182446
(`bootstrap/test/run-mcp.test.ts`), except the broken pin, which that suite does not
check; not run under Codex or any other real host.
Under Codex the stub does no harm: Codex keeps no cache that blocks the server, and the next session
starts it again and finds the slot `ensure` installed (K9, Codex 0.148.0: after a start
timeout the next session installed and ran). Nothing resumes an aborted start; it is
simply retried. The entry itself answers `initialize` before doing anything that can
fail, so the real server never ends before the handshake either (plan spec). No starter
call on `SessionEnd` or `Interrupt` (timeout 1 s, at most 3 s; table above).

**Format of the plugin decides.** A plugin whose root `plugin.json` carries the Agent
Plugins `$schema` (as the onboarding example below) is read in the Agent Plugins format
instead (`codex-rs/core-plugins/src/manifest.rs:160-190`,
`codex-rs/core-plugins/src/loader.rs:1592,1647-1655`). Its MCP file needs
`"$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"`, `mcpServers` and
`"type": "stdio"`, and rejects unknown keys, so the declaration above does not load
there. In exchange Codex substitutes `${PLUGIN_ROOT}` in `args`, `env` and `cwd`, sets
`PLUGIN_ROOT` and `PLUGIN_DATA` in the server's environment and starts it in the plugin
root (`codex-rs/codex-mcp/src/agent_plugin_config.rs:38-70,150-247`): there
`"command": "sh", "args": ["${PLUGIN_ROOT}/bootstrap/getty-bun.sh", "run-mcp",
"dist/server.js", "codex"]` would need no locator. Source-checked only; no real Codex has
run it. The `GETTY_HOME` and `GETTY_BUN_MIRROR` limit stays; whether that format accepts
`env_vars` is not checked.

A provider-side locator (a template beside the starter, specified in the contract) waits
for a second MCP consumer with the same need; until then the search is Codex's quirk and
the consumer's code.

## Review trust and activation

Installing or enabling a plugin does not trust its hooks. Codex keeps trust per hook under
`hooks.state."<key>"` in the user's `config.toml`, the key being
`<plugin>@<marketplace>:<hooks file>:<event>:<group>:<handler>`: `<event>` is the
snake_case label (`user_prompt_submit`), `<group>` is the 0-based index into that event's
array in the hooks file and `<handler>` the 0-based index into that group's `hooks`, so a
group inserted before a hook shifts its key and leaves it `untrusted`. A hook without an
entry is `untrusted` and does not run; one whose hash differs is `modified`, and what
happens to it depends on the version (below).
[Review and trust hooks](https://learn.chatgpt.com/docs/hooks.md#review-and-trust-hooks)
(documented). Source-checked at openai/codex `3d2ee51` (`rust-v0.153.4`), paths under
`codex-rs/`: `hooks/src/engine/discovery.rs:664-665`, `:713-718`, `:794-811`;
`hooks/src/lib.rs:113-123`, `hooks/src/declarations.rs:35-37`,
`plugin/src/plugin_id.rs:45-47`; and at `e238de1` (`rust-v0.175.0`):
`hooks/src/lib.rs:106-136`, `hooks/src/engine/discovery.rs:637`, `:655`, `:849`.

**What the trust covers depends on the Codex version.**

- **Up to 0.163.x: the hook definition only.** `trusted_hash` is SHA-256 over the event,
  the matcher and the handler: the command as written (on Windows `commandWindows`) with
  `${PLUGIN_ROOT}` unexpanded, the timeout, `async`, `statusMessage` and a non-default
  `additionalContextLimit` (at `3d2ee51`: `discovery.rs:513-517`, `:559-566`, `:766-791`;
  `config/src/fingerprint.rs:50-62`). Neither key nor hash holds the plugin version, the
  cache path or the files the command runs. A `modified` hook is skipped like an
  `untrusted` one (`discovery.rs:713-718`).
- **From 0.164.0 (released 2026-10-23; still so in 0.175.0 and on main `4a5f635`,
  2026-12-10): the definition plus the plugin's contents.** `hooks/list` reports
  `currentHash` as `<definition hash>/<content hash>`; the content hash is SHA-256 over
  every file and directory name and every file's bytes under the plugin root, except
  `__pycache__`, `.venv`, `*.pyc` and `*.egg-info`. It is stored as `trusted_hash` plus
  `trusted_content_hash`; a differing definition or content hash makes the hook
  `modified`. Only a hook without an entry is skipped: one with any entry stays in the
  session, and Codex hashes the plugin root before each of its runs, inside the hook's
  timeout. On a mismatch the hook's command does not start; the run fails with "plugin
  contents changed; hook approval required" (the same text for a changed definition) and
  Codex goes on, unless the hook has `onFailure: "block"` (from 0.173.0): then every run
  applies the event's block, so the prompt or tool call is blocked or a start hook stops
  the turn ([Exit codes in Codex](#exit-codes-in-codex)), until the user reviews the hook
  again. An entry written by 0.163.x or older (`trusted_hash` alone) is carried over
  once: the first check pins the contents it finds as a baseline in
  `<CODEX_HOME>/.hook-trust/`. Source-checked at `e238de1`:
  `hooks/src/engine/plugin_fingerprint.rs`, `plugin_trust.rs:27-115`,
  `discovery.rs:293-311`, `:861-907`, `:956-958`, `command_runner.rs:230-248`,
  `events/user_prompt_submit.rs:149-156`, `events/pre_tool_use.rs:227-229`,
  `events/common.rs:75-89`, `engine/mod.rs:245-255`; `plugin_fingerprint.rs` is absent at
  `rust-v0.163.0` and the same file at `rust-v0.164.0`, `rust-v0.175.0` and main.
- **Symlinks.** Installation copies regular files and directories only and drops
  symlinks, in every version checked (`core-plugins/src/store.rs:790-814` at
  `rust-v0.153.4`, `:736-760` at `rust-v0.175.0`), so a symlink or other non-regular entry
  arises only when something writes into the installed root. From 0.164.0 it fails the
  fingerprint: the plugin's hooks disappear from `/hooks` and cannot be reviewed
  (`discovery.rs:861-872`), and a hook with an earlier entry fails at run time
  (source-checked at `e238de1`).
- **A lean root (from 0.164.0).** The whole root is hashed on every run of every one of
  its hooks, inside the hook's timeout, and the time counts toward the run's `durationMs`
  (`command_runner.rs:218-248` at `e238de1`). Executed on codex-cli 0.175.0, Linux x64
  (card `agent-bun-runtime k94`, measured in the k96 probe; a `UserPromptSubmit` hook
  running `true`, 21 turns on one app-server thread, `durationMs` from `hook/completed`),
  medians per run: a root of 2 files, 8-10 ms; a getty-bun-shaped root (6 files, 144 KB:
  the starters plus the bundle), 12 ms; about 3 MB in 172 files, 77-81 ms (single runs
  53-121 ms). Against the 2-file root that is about 3 ms more per run for the lean root
  and about 70 ms more for 3 MB, some 20-25 ms per MB at that file density (derived; one
  host, and these points do not separate size from file count). Guidance from these
  numbers, not a Codex limit: ship in the installed root only what runs or is read, the
  manifests, the hooks files, the skills, `bootstrap/` and the committed bundle; no
  `node_modules`, sources, tests, fixtures or `.git`. A hot hook (`PreToolUse`,
  `UserPromptSubmit`) pays the hash on every call, and each matching hook of the plugin
  hashes the root for itself (source-checked, `plugin_trust.rs:27-49`; not measured).
  Installing Bun into `GETTY_HOME` leaves the root's hash unchanged (executed, k96).

Executed on 2026-12-10, Linux x86_64, with codex-cli 0.153.4 and with 0.175.0
(`npm install --prefix <tmp> @openai/codex@0.175.0`): isolated `HOME`, `CODEX_HOME` and
`GETTY_HOME`; a local marketplace (`codex plugin marketplace add <dir>`, `codex plugin add
probe@<marketplace>`) whose plugin has one `UserPromptSubmit` hook,
`sh "${PLUGIN_ROOT}/bin/hook.sh"`, appending a marker line to a file; each turn
`codex exec --json --skip-git-repo-check -s read-only "ping" < /dev/null` against a local
mock Responses endpoint (a `model_providers` entry with a `127.0.0.1` `base_url`), on
0.175.0 also `codex exec` without `--json` and a turn over `codex app-server`
(`thread/start`, `turn/start`) for the hook's run status; trust read and granted through
`codex app-server` as below. "Ran" means the marker line appeared.

- 0.153.4: untrusted, skipped; granted, ran. Reinstalled at the same version with a changed
  script, then as 0.1.1 (new cache directory) with another change: `currentHash`
  unchanged, `trusted`, each new script ran without a review. A changed `timeout` turned
  the hook `modified` and it was skipped.
- 0.175.0: untrusted: no hook run reported, no marker, the turn answered. Granted, ran,
  `config.toml` holding `trusted_hash` and `trusted_content_hash`. Reinstalled at the same
  version with a changed script: same definition hash, new content hash, `modified`. The
  next turn reported the hook started and then `failed` with "plugin contents changed;
  hook approval required" (`hook/completed` over app-server; `codex exec` printed `hook:
  UserPromptSubmit Failed` on stderr, its `--json` stream has no hook events); no marker,
  the turn answered. Adding `onFailure: "block"` (new definition hash, `modified`): the
  run was `blocked` with the same error, the turn completed without a model request or an
  answer (`codex exec --json`: `turn.completed`, no `agent_message`, exit 0). Granted,
  ran; the next changed script: `blocked` again. In a fresh `CODEX_HOME`, an entry with
  `trusted_hash` alone (written by hand in the shape 0.153.4 writes) let the hook run and
  pinned the baseline; the next changed script was `modified` and its run `failed` with
  the same error.

- With getty-bun itself (codex-cli 0.175.0, the starters and a codec entry as plugin,
  trust granted the same way; card `agent-bun-runtime k96`): untrusted, none of the five
  hooks ran, `GETTY_HOME` stayed empty and the turn answered. A changed starter, a rebuilt
  `dist/hook.js` or a changed hooks file each turned the hooks `modified`; every run then
  failed with "plugin contents changed; hook approval required" and the entry never
  started, until a new grant made them `trusted` again. The Bun install into
  `GETTY_HOME` did not change the root's hash. `--dangerously-bypass-hook-trust` ran the
  `modified` hooks and logged one `error` item per hook group naming the flag. The
  definition hashes of the same hooks were equal on 0.153.4 and 0.175.0.

The documentation's "if a plugin update changes a bundled script, Codex requires a new
review" ([plugin-bundled hooks](https://learn.chatgpt.com/docs/hooks.md#plugin-bundled-hooks))
holds from 0.164.0, where any changed file counts, and not for 0.163.x and older.

**For a consumer: expect a re-review after every plugin update.** On current Codex a Bun
pin bump (re-rendered starters), a rebuilt entry (both executed, k96), or a new manifest
version alone (the manifest is a file under the root; source-checked) changes the plugin's
contents. Until the user reviews the hooks again, each run fails with the trust error and
Codex goes on without the hook; a hook with `onFailure: "block"` blocks its event on every
run instead. Say so in the consumer's `Changes`. Only Codex 0.163.x and older keep the
trust across such an update; there the consumer's own release review is the boundary for
its scripts. Keep runtime writes out of the plugin root, which would turn the plugin's own
hooks `modified`; getty-bun keeps its store in `GETTY_HOME`.

**Granting trust.** The user grants it: `/hooks` in the CLI, **Review hooks** in the
desktop app. `/hooks` writes the entry through the app-server: `hooks/list` returns each hook's
`key`, `currentHash` and `trustStatus`; `config/batchWrite` with one edit, `keyPath`
`hooks.state`, `mergeStrategy` `upsert`, value `{"<key>": {"trusted_hash":
"<currentHash>"}}`, and `reloadUserConfig: true`, is the request `/hooks` sends
(`tui/src/hooks_rpc.rs:58-92` at 0.153.4, `:64-98` at 0.175.0). The same request serves
both version ranges: from 0.164.0 the app-server splits the combined `currentHash` into
`trusted_hash` and `trusted_content_hash` (`app-server/src/config_manager_service.rs:455-485`
at 0.175.0, `:475-505` on main). Source-checked; executed on 0.153.4 and 0.175.0 in the
runs above (not run before, ran after). That route is for the user's own tooling. A plugin,
its hooks and its setup skill never write `hooks.state` for their own hooks; only a test
writes it programmatically, in its isolated `CODEX_HOME`. The entry is a persisted review
decision, not `--dangerously-bypass-hook-trust`, and natural-language consent never stands
in for it. After edits, use the client's supported reload flow and inspect the active
definitions.

## Setup skill and onboarding

Bundle `skills/setup/SKILL.md` for repair and diagnosis
([setup-and-installation.md](setup-and-installation.md)). The portable root `plugin.json`
can name it as onboarding skill:

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "example-getty-consumer",
  "version": "0.1.0",
  "description": "Example consumer of the Getty Bun contract.",
  "extensions": {
    "com.openai": {
      "onboardingSkill": "./skills/setup/SKILL.md"
    }
  }
}
```

The path is relative to the plugin root. Onboarding runs when the user invokes the setup
action after installation; it is neither an install hook nor the install path. The
compatibility manifest places `onboardingSkill` in `.codex-plugin/plugin.json`; an inline
`extensions.com.openai` object replaces that overlay rather than merging with it.
[Plugin packaging and onboarding](https://developers.openai.com/plugins/build/plugins.md#add-an-onboarding-skill)
(source-checked manifest example, not a tested plugin). Do not invent a `codex plugin
setup` command.

## Distribution surfaces

Current packaging guidance supports lifecycle hooks for manually installed Codex desktop
plugins and excludes plugins containing lifecycle hooks from the public plugin directory;
the local runtime separately documents hooks supplied by enabled plugins. Treat
distribution eligibility and runtime capability as separate checks.
[Packaging rules](https://developers.openai.com/plugins/build/plugins.md#bundled-mcp-servers-and-lifecycle-hooks),
[local hook discovery](https://learn.chatgpt.com/docs/hooks.md#where-codex-looks-for-hooks).
The committed starters and bundle must exist in the execution environment; a plugin
installed elsewhere supplies nothing locally.

## Validate the integration

Phase 3a gate in agent-bun-runtime: real Codex (0.153.4 on the development machine) with
isolated `HOME`, `CODEX_HOME` and `GETTY_HOME`: plugin install, hook trust, the first
session installs Bun, the hook's effect arrives. A consumer checks the same for its own
hooks, plus: concurrent sessions (one download), a lock wait that runs out, a wrong `bun`
on PATH, re-review after a plugin update (from Codex 0.164.0 any changed file in the
plugin, up to 0.163.x a changed hook definition only), stdout byte for byte, and the
exit-code behavior above.

stdin, source-checked: Codex writes the hook object with `write_all` and drops the stdin
handle right after, which closes the pipe for a local hook
(`codex-rs/hooks/src/engine/command_runner.rs:318-327`; the closing itself is tokio
behavior, not read). For a hook in a remote environment the exec server keeps stdin open,
and Codex wraps the command so the hook still reaches end of input: under `sh` it pipes
the object through `printf '%s'`, under PowerShell through
`[Console]::In.ReadLine() | <command>` (`codex-rs/core/src/hook_environment_executor.rs:182-200`).
The SDK reads one object and does not wait for end of input either way, and the starters
end when the entry ends (`getty-bun.ps1`: executed, scenario 8b; `getty-bun.sh` `exec`s
Bun). Not yet measured: that a real hook gets end of input on the local path, and what the
PowerShell pipeline of the remote path does to non-ASCII bytes (derived: it re-encodes
with `$OutputEncoding`).

Windows goes as a card to the windows-developer board. Record the Codex version, surface,
package format, and distribution route; source and schema checks alone establish neither
runtime support nor directory eligibility.
