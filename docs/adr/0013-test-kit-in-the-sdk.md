# 0013: The test kit lives in the SDK, and the bootstrap harness is copied, not shared

Status: accepted, 2026-12-03 (owner: hub `agent-developer`, test kit spec
`docs/specs/test-kit.md` there, spike K0, brief K1: the kit in the SDK as the export
`./testing`, the conformance suite mandatory for plugins, the bootstrap harness independent
of the SDK).

## Context

Every consumer builds its own test scaffold: a temporary HOME and `GETTY_HOME`, a call of the
starter, hand-written host JSON, a pin comparison. Only this repository has a sandbox with a
starter call, a hostile project and Claude Code and Codex fixtures, and it keeps them in
`bootstrap/test/lib/` and `test/gate/`, which are not published. The K0 spike read both and
sorted what is path-free (usable by a consumer as it is) from what hangs on this repository's
layout (`REPO`, `bootstrap/`, `.dev/` fixture archives).

The bootstrap suite runs in phase 1, before the SDK exists, and must keep running without it
([ADR 0001](0001-layout-and-delivery.md)). A kit in the SDK therefore cannot be what the
bootstrap suite imports.

## Decision

- **One more export, `@getty/agent-bun-runtime/testing`**, same package, same version, same
  tag. `package.json` gets `exports["./testing"]` and `"sideEffects": false`; `files` stays
  `["dist"]`. The kit holds: `sandbox`, `starter`/`status`/`readySlot`, `run`/`killTree`,
  `buildEnv`, `startServer`, `makeHostile`, `pinMatches`, `hostInput`/`expectHostOutput`/
  `expectHookFailure` and `conformance`.
- **Isolation from the hook path.** No module outside `src/testing/` imports from it; of
  `src/testing/` only `conformance.ts` imports `bun:test` (a failed check elsewhere throws an
  `Error`). So a consumer's hook bundle, which imports the root and a codec, never reaches the
  kit. Held by `test/testing/isolation.test.ts` (sources, every run) and
  `test/gate/testing-isolation.test.ts` (the packed tarball bundled into a consumer: no
  `bun:test`, no kit symbol, byte-equal with and without the kit in the package).
- **Host input as constants.** The package reads none of its own files (ADR 0003), so the
  hook objects the kit hands out are TypeScript constants (`src/testing/host-inputs.ts`), not
  the JSON files of `test/fixtures/`. Two sources, one comparison: `test/testing/host-inputs.test.ts`
  checks the constants against the fixtures and decodes each through the real codec.
- **The bootstrap harness is copied, not shared.** `src/testing/` takes over the path-free
  parts of `bootstrap/test/lib/harness.ts` (`run`, `killTree`, `buildEnv`, `pathWithoutBun`,
  the scoped dirs, `starterCmd`, `starter`, `status`, `startServer`) and of
  `test/gate/support.ts` (`makeHostile`, `hostileEnv`, `markersLeft`), with the plugin root as
  a parameter. `bootstrap/test/lib/` stays as it is and does not import `src/`. What the
  copy leaves behind: the lock, live-process, Git Bash and slot-planting helpers (starter
  internals), the raw-TCP "end" cut of the server (Windows PowerShell 5.1), and the fixture
  archives under `.dev/`.
- **Drift test instead of sharing.** `test/testing/drift.test.ts` runs the kit's functions and
  the harness's on the same inputs (`buildEnv`, `pathWithoutBun`, `starterCmd`, `run`,
  `startServer` and `archivePath`, the hostile project of the gate's support) and fails where
  they differ. A change to one of these that the other copy does not follow breaks the sdk job.
  Not compared: `starter`, `status`, `killTree`, the cleanup list and the server's cut. The
  starter helpers are exercised against this repository's own starter by
  `test/testing/starter.test.ts`; the other three have kit tests of their own (timeout kill, cleanup order, the cut), so a
  change to them in the harness alone is not caught.
- **The conformance suite has two modes**, because a bundled entry carries its handler and
  can show only what its input provokes: process mode (the bundle as a process, directly or
  through `getty-bun.sh run`) and in-process mode (the consumer's `options(argv)` with the
  handler replaced, driving `main()`). A plugin that wants the full suite keeps its
  `MainOptions` apart from the start (two lines in `hook.ts`).

## Consequences

- The package grows by the kit (about 1,300 lines of source and its declarations); no
  runtime dependency is added, and the hook bundle of a consumer does not change.
- A duplicate with a test is the price of a bootstrap suite that needs nothing from the SDK.
  If the bootstrap suite ever may depend on `src/`, the copies can collapse into the kit; this
  ADR then gets a successor.
- The kit's host input is valid input for the codec, not a record of a host. A test on it
  proves the codec and the handler, not Claude Code or Codex (evidence labels in
  `test/fixtures/*/README.md`).
- The CRLF scenario of the conformance suite runs on Windows only; elsewhere it is registered
  as a skip that names its reason. No Windows run has seen it yet (CI `windows-latest` is the
  first).
- `bun:test` stays a Bun-provided module, not a dependency; `@types/bun` is already a dev
  dependency of every consumer.
