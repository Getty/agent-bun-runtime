# Release checklist: 0.2.1

The release after 0.2.0 of `@getty/agent-bun-runtime` and of the consumer skills in `skills/`:
the two Claude Code outputs ruler needs to move onto getty-bun (ruler's part A report,
gaps N1 and N2; the owner's answer R1 (b) of 2026-11-30: 0.2.0 ships without them, 0.2.1
follows directly). Built on branch `next-0.2.1` from `main` at `01a53b8` (tag `v0.2.0`);
cards `k75` (codec) and `k76` (release). Nothing here is done by an agent without the
owner's explicit go: the pull request, the merge into `main`, the tag, the GitHub release
and npm are behind the publish gate.

Both changes extend open unions (ADR 0009, "Open unions"): a new effect kind and a new
`ContextPlacement`. The new effect is the first one written as plain text, not JSON
([ADR 0012](adr/0012-release-0.2.1-compaction-and-tool-batch.md) amends ADR 0009 there).
No starter, pin, version table or workflow changes; `contractVersion` stays 1.

## What 0.2.1 adds

- **`compaction-instructions`** `{ kind: "compaction-instructions", text }`, a new effect.
  The Claude Code codec delivers it on `PreCompact` only, and alone: the text and one LF
  on stdout, not JSON. Claude Code trims it and appends it to the instructions for the
  compaction summary, after the user's `/compact` text and a blank line, on manual and
  auto compaction (ruler N1). The codec rejects text that is blank or starts with `{`
  after trimming: Claude Code may read such stdout as hook JSON first. Codex delivers it
  nowhere.
- **`add-context` at `tool-batch-result`**, a new placement for Claude Code's
  `PostToolBatch`: `additionalContext` reaches the model once, after the results of every
  tool call of the batch, before the next model request (ruler N2). `notify-user` works
  there too. Codex has no batch event and rejects the placement.
- `PreCompact` and `PostToolBatch` move from the events the Claude Code codec decodes
  generically to its events with rules (seven in total); `notify-user` stays unsupported
  on `PreCompact`, whose `systemMessage` Claude Code discards.

**Evidence.** The hooks reference now documents `PreCompact` stdout as "instructions for
the compaction summary" (`hooks.md:842`, `:3517-3519`, fetched 2026-11-30); it did not
when ruler measured it (ruler `docs/design/measurements.md`, measurement 4). Both
behaviors are source-checked against `@anthropic-ai/claude-code-linux-x64@2.1.332`
(byte offsets in `src/claude-code.ts`) and executed on Claude Code 2.1.332 on Linux x64 in
`-p` against an isolated home on 2026-11-30, with hand-written hooks writing the bytes the codec
writes: a manual `/compact` carried both the hook's and the user's instruction into the
summary; a valid JSON object on `PreCompact` stdout was appended verbatim, an invalid one
failed the hook; `PostToolBatch` context reached the model after the tool result. The
auto-compaction path of `PreCompact` is source-checked only, plus ruler's measurement 4.
No real Claude Code has run the codec itself, and no Windows host has run either event;
ruler's live check after its move is the first. The CI gate runs both events through the
packed package and each starter, Windows included (byte-exact, no host).

## Before the merge

`bun` in these steps is Bun 1.4.5, the pin in `bootstrap/versions.json`; on a machine
without Bun, the harness Bun `.dev/harness/bun` (team skill `getty-bun-core`).

1. Every job of the pull request's CI run on the branch head is green, the macOS and
   Windows legs included, and the gate JUnit of every gate leg shows no skip
   (`assert-tests-ran.ts` in strict mode).
2. `getty-bun-reviewer` and `getty-bun-windows-reviewer` approved the branch head.
3. From a clean checkout of the branch head, with the pinned Bun:

   ```sh
   bun install --frozen-lockfile
   bun run typecheck
   bun test ./test/
   bun pm pack --dry-run          # dist/ (index, codex, claude-code and their .d.ts), README.md, LICENSE, package.json
   bun bootstrap/render-pin.ts --table bootstrap/versions.json --version 1.4.5 \
     --check bootstrap/getty-bun.sh bootstrap/getty-bun.ps1
   bun bootstrap/render-template.ts --check
   ```

   The starters are unchanged since 0.2.0, so the pin and template checks must pass
   without a re-render.

## Release

As 0.2.0: the stamp is part of the branch, `main` gets it with the merge, and the tag
follows the merge. Who does what: the agents on the branch (steps 1 and 2), Getty (step
3, the pull request too), cai-admin (step 5); nobody publishes by hand.

1. **Stamp commit**, the last commit on `next-0.2.1`, after "Before the merge":
   - `package.json`: `"version": "0.2.1"`.
   - `Changes`: `{{$NEXT}}` becomes the version line in the house format,
     `printf '%-9s %s' 0.2.1 "$(date -u '+%F %TZ')"` (the UTC time of the stamp commit);
     a new `{{$NEXT}}` and a blank line above it. The entries below stay unchanged.
   - The status paragraphs of `README.md` and `docs/plan.md` say that 0.2.0 is released
     and 0.2.1 lands through a pull request from `next-0.2.1`; they cite no CI run (the
     GitHub release names them, step 7). The README's skilletor example takes
     `"ref": "v0.2.1"`.
2. **Pull request CI green on the stamp commit**, every job of every leg, and both
   reviewers approved that head.
3. **Merge** the pull request into `main` (Getty). The commit `main` points at after the
   merge is the commit that gets tagged.
4. **Push CI on `main`** on that commit: every job green.
5. **Tag and push** (cai-admin): `git tag -a v0.2.1 -m "0.2.1" <commit>` and
   `git push origin v0.2.1`. The tag pins the SDK source and the skills
   (`"ref": "v0.2.1"`, `"path": "skills"`).
6. **The workflow publishes**, unchanged since 0.1.1: `publish.yml` checks that the tag
   equals `v<package.json version>` and that `Changes` has a stamped entry for it, packs
   with Bun 1.4.5 and publishes through OIDC with provenance. A failed publish job is
   re-run from the same tag.
7. **Check and announce:** the publish run is green;
   `npm view @getty/agent-bun-runtime@0.2.1 dist.tarball` answers, the package page shows
   the provenance. Then the GitHub release for `v0.2.1` with the `Changes` entry, naming
   the tagged commit, the green pull request run, the green push CI run on `main` and the
   publish run.

## For consumers: from `v0.2.0` to `v0.2.1`

Nothing breaks on a bump: no starter changes, so the rendered starters in `bootstrap/`
stay byte-identical with `bun_version` 1.4.5. A handler that switches over effect kinds or
placements already keeps a default branch (ADR 0009). One input check is stricter: on
`PreCompact` and `PostToolBatch`, a `session_id` or `cwd` that is present but not a string
now fails with `HOOK_INPUT_INVALID` (`src/claude-code.ts:291`).

1. **Bump.** `.claude/skilletor.json`: `"ref": "v0.2.1"`; `@getty/agent-bun-runtime`
   `0.2.1` exactly in `devDependencies`; `bun install`, commit `bun.lock`;
   `skilletor sync --scope project` (the consumer skill `getty-bun-integration` documents
   the new effect and placement); rebuild the bundled entry.
2. **Per consumer:**
   - **ruler** (new consumer, the reason for this release): `PreCompact` returns
     `compaction-instructions` with its `<!-- ruler -->` block, which starts with `<`, not
     `{` (N1); `PostToolBatch` and `UserPromptSubmit` return `add-context` at
     `tool-batch-result` and `prompt-input` (N2). Its other decisions stand as the owner
     answered them on 2026-11-30: on Windows the exec form through winlaunch (R2 (b)),
     Bun installed by an async `SessionStart` `ensure` with timeout 600 and every other
     hook through `run-ready` (R3 (a)), no `SessionEnd` hook (R4 (a)). ruler's release
     waits on 0.2.1; its live check (auto-compaction mid-turn and `/compact`, Claude Code
     in an isolated home) is the first real run of this codec path.
   - **skilletor, loadguard, agent-irc:** nothing to adopt; bump when convenient.

## Not in 0.2.1

Everything listed under "Not in 0.2.0", and the other gaps of ruler's report: a quiet
`run-ready` (N6), an unlimited `maxInputBytes` (N7), atomic appends on Windows (N8), and
winlaunch's `run` through PowerShell (N3, N4), which belongs to the windows-developer hub.
