# 0014: The starters keep the user's environment for what the entry starts

Status: accepted, 2026-12-04 (owner decision: the starter restores the variables it
removes; design by the main session within that scope). Extends the "Bun without the
project" rule of [0011](0011-release-0.2.0-interface.md) and
[the contract](../../skills/getty-bun-integration/references/contract.md); amends nothing
in them.

## Context

The starters remove `BUN_OPTIONS`, `BUN_INSPECT_PRELOAD`, `BUN_INSPECT`,
`BUN_INSPECT_CONNECT_TO`, `NODE_PATH`, `NODE_COMPILE_CACHE` and `BUN_INTERNAL_WEBVIEW_HOST`
from the process environment, and set `BUN_RUNTIME_TRANSPILER_CACHE_PATH` to `0`, so that
the user's project cannot change what the pinned Bun runs (`getty-bun.sh`, main;
`getty-bun.ps1`, `Invoke-GettyBun`). The cleanup covers the whole process tree below the
starter. A target the entry starts later, such as a `claude` launched by the ACK wrapper
`claude-with` through `process.execve`, therefore never sees the user's `NODE_PATH` or
`BUN_OPTIONS` (ACK port report, 2026-12-04, Concerns). The cleanup is right for Bun; it is
wrong for the next program.

## Decision

- Before the cleanup, the outermost starter copies every one of the eight variables above
  that is set into `GETTY_BUN_ORIG_<name>` (exported) and sets `GETTY_BUN_ENV_SAVED=1`.
  Bun does not read these names, so the entry's Bun is as isolated as before.
- A starter that finds `GETTY_BUN_ENV_SAVED` already set saves nothing: it is nested (an
  entry started it again) or it is the PowerShell starter forwarded to by the POSIX one under
  Git Bash, and the values it sees are the cleaned ones. The first copy stands.
- The SDK exports `restoreUserEnv(env)`: a new object in which each of the eight variables
  has its saved value, and is removed when no copy exists (the user had not set it, which
  includes the `0` the starter set for Bun), without the `GETTY_BUN_ORIG_*` copies and the
  marker. Without the marker it returns a plain copy. An entry passes the result as the
  environment of the target (`process.execve`, `Bun.spawn`). Restoring without dropping the
  marker would make the target's own hooks skip the save, so the marker goes with the copies.
- An empty value is kept by the POSIX starter. On Windows an empty variable is an unset one
  (Windows PowerShell 5.1 and pwsh before 7.5), so it is not kept there.
- `contractVersion` stays 1: this adds optional variables and one export, in the style of
  [0011](0011-release-0.2.0-interface.md) and [0012](0012-release-0.2.1-compaction-and-tool-batch.md).
  `getty-bun.cmd` runs `getty-bun.ps1` and needs no change.

## Consequences

- The copies reach every process below the starter, a tool the entry starts included, so
  a value such as a `BUN_OPTIONS` preload sits in the tree under another name. Nothing reads
  them unless the entry calls `restoreUserEnv`. An entry that restores the environment for a
  target puts the user's `BUN_OPTIONS` back for a Bun that target starts: that is the point,
  and the entry's call to make.
- A target started without `restoreUserEnv` inherits the marker and the copies, and its own
  hook starters skip the save: they see the cleaned variables, which equal what the outer
  starter left, and lose nothing further.
- Windows behaviour (PowerShell 5.1, pwsh, the Git Bash forwarding) is checked only by the
  CI legs of `bootstrap/test/user-env.test.ts`; this machine has no PowerShell.
