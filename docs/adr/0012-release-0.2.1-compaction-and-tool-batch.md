# 0012: 0.2.1 adds compaction instructions and the tool-batch placement

Status: accepted, 2026-11-30 (owner: ruler's gaps N1 and N2 ship as 0.2.1 directly after
0.2.0, answer R1 (b) relayed by cai-admin; the shapes below are the main session's design
within that scope, cards `k75`, `k76`). Amends
[0009](0009-first-release-claude-code-and-consumer-skills.md) in one point: "All effects
are JSON on stdout with exit 0".

## Context

ruler, the fourth consumer, writes on two Claude Code events what the codec of 0.2.0
cannot: on `PreCompact` plain text that Claude Code appends to the instructions for the
compaction summary, and on `PostToolBatch` `additionalContext`. ruler measured both
(its `docs/design/measurements.md`, measurement 4 and the acceptance run). The hooks
reference now documents `PreCompact` stdout as "instructions for the compaction summary"
(`hooks.md:842`, `:3517-3519`, fetched 2026-11-30). On Claude Code 2.1.332 the claude
worker source-checked both and ran hand-written hooks in `-p` on Linux x64: hook stdout
whose trimmed text starts with `{` may be read as hook JSON first (a valid object was
appended verbatim to the instructions, an invalid one failed the hook), and
`systemMessage` is discarded on `PreCompact`.

## Decision

- A new effect kind `compaction-instructions` `{ kind, text }`, `text` a non-empty
  string. The Claude Code codec delivers it on `PreCompact` only and alone, as the text
  and one LF on stdout, **not JSON**: the first effect whose output is plain text. Text
  that is blank or starts with `{` after trimming is `HOOK_EFFECT_UNSUPPORTED`, a rule
  simpler and stricter than Claude Code's own JSON detection. `notify-user` and
  `add-context` are not offered on `PreCompact`. Claude Code's cut at 10,000 characters is
  documented, not enforced. Codex delivers the effect nowhere.
- A new `ContextPlacement` `tool-batch-result`: `add-context` on `PostToolBatch`, once
  after the results of every tool call of the batch, before the next model request. A new
  placement, not `tool-result`: that one is `PostToolUse`'s, which fires per call and
  places the context next to one result. `notify-user` works on `PostToolBatch`.
- `PreCompact` and `PostToolBatch` become events with rules; their envelope lifts
  `session_id` and `cwd` only, `tool` stays absent.

Both additions extend open unions (0009, "Open unions"); `contractVersion` stays 1.

## Consequences

- A handler that switches over effect kinds or placements needs no change; one that
  assumed every codec output is JSON (a test harness, a wrapper parsing hook stdout) must
  allow plain text on `PreCompact`.
- Only the Claude Code `PreCompact` path of this release has been executed on Linux x64,
  through hand-written hooks, not the codec; the auto-compaction path is source-checked
  only, plus ruler's measurement. A real Windows host has run neither event.

## Note, 2026-12-08 (card `k84`, unreleased)

The Claude Code codec also delivers `add-context` at `tool-result` on `PreToolUse`,
alone or beside any `tool-permission`: Claude Code places a `PreToolUse`
`additionalContext` next to the tool's result, the position `tool-result` already names,
so no new placement is needed and the union does not grow. This widens 0009's
`tool-result` (`PostToolUse`) to `PreToolUse` and `PostToolUse` on Claude Code; an
`add-context` on `PreToolUse` that was `HOOK_EFFECT_UNSUPPORTED` is now delivered. The
test kit's rule table follows. Executed on Claude Code 2.1.339 in `-p`, Linux x64,
through the codec and `main()`: alone, with `allow` and with `deny`; with `ask`
source-checked only. The Codex codec does the same (card `k85`): `additionalContext` in
the same `hookSpecificOutput` as `deny` or `tool-input`, executed against codex-cli
0.153.4 (`codex exec`, Linux x64): alone, with `deny` and with `tool-input` the context
reached the model.
