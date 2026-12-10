# Release checklist: 0.2.0

The release after 0.1.1 of `@getty/agent-bun-runtime` and of the consumer skills in `skills/`:
what skilletor, loadguard and agent-irc need to move onto getty-bun (`docs/plan.md`,
"Release 0.2.0"; [ADR 0010](adr/0010-claude-code-on-windows-cmd-polyglot.md),
[ADR 0011](adr/0011-release-0.2.0-interface.md)). Built on branch `next-0.2.0` (hub card
`agent-developer k14`). Nothing here is done by an agent without the owner's explicit go:
the merge into `main`, the tag, the GitHub release and npm are behind the publish gate.

0.2.0 is published by the workflow `.github/workflows/publish.yml` (trusted publishing),
not by hand: a pushed tag `v0.2.0` starts it. The workflow and the trusted publisher on
npm exist since 0.1.1 (tag `v0.1.1` on `6d8c9ff`, publish run 46110761011), so this
release sets nothing up.

## Before the merge

`bun` in these steps is Bun 1.4.5, the pin in `bootstrap/versions.json`; on a machine
without Bun, the harness Bun `.dev/harness/bun` (team skill `getty-bun-core`).

1. Every job of the pull request's CI run on the branch head is green, the macOS legs
   included (`scenarios`, `gate`, `hook-cost` on `macos-15` and `macos-15-intel`, `sdk` on
   `macos-15`), and the gate JUnit of every gate leg shows no skip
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
   bun bootstrap/render-template.ts --check --nunjucks <dir>/node_modules/nunjucks   # nunjucks 3.2.4 outside the checkout
   ```

   `render-template.ts --check` covers both starter templates and the copy of
   `bootstrap/getty-bun.cmd` in `skills/getty-bun-install/bootstrap/`.
4. `bootstrap/versions.json` carries the two new rows `darwin-x64` and `darwin-aarch64`
   for 1.4.5, checked against Bun's signed `SHASUMS256.txt.asc` (ADR 0005; signer
   `F3DCC08A8572C0749B3E18888EAB4D40A7B22B59`, the check recorded in
   `bootstrap/README.md`).

## Release

The stamp is part of the branch, so `main` gets it with the merge and the tag can follow
the merge directly. Who does what: the agents on the branch (steps 1 and 2), Getty
(step 3), cai-admin (step 5); nobody publishes by hand.

1. **Stamp commit**, the last commit on `next-0.2.0`, after "Before the merge":
   - `package.json`: `"version": "0.2.0"`.
   - `Changes`: `{{$NEXT}}` becomes the version line in the house format,
     `printf '%-9s %s' 0.2.0 "$(date -u '+%F %TZ')"` (the UTC time of the stamp commit);
     a new `{{$NEXT}}` and a blank line above it. The 0.1.1 entry below stays unchanged.
   - The status paragraphs of `README.md` (above "The SDK", it ships in the tarball) and
     `docs/plan.md` say that release 0.2.0 lands through PR 6. They cite no CI run: the
     runs of the merge commit do not exist before the merge, and a line that cites a gate
     names both runs (release-0.1.0.md, step 1). The GitHub release names the runs
     (step 7). The README's skilletor example takes `"ref": "v0.2.0"`, like the skills.
2. **Pull request CI green on the stamp commit**, every job of every leg, and both
   reviewers approved that head ("Before the merge", steps 1 and 2).
3. **Merge** PR 6 into `main` (Getty), with a merge commit, as PR 7 did for 0.1.1. The
   merge commit is the commit that gets tagged.
4. **Push CI on `main`** on the merge commit: every job green.
5. **Tag and push** (cai-admin): `git tag -a v0.2.0 -m "0.2.0" <merge commit>` and
   `git push origin v0.2.0`. The tag is the go for the publish, and it pins the SDK source
   **and** the skills (`"ref": "v0.2.0"`, `"path": "skills"`).
6. **The workflow publishes.** `publish.yml` runs on the pushed tag only. It checks that
   the tag equals `v<package.json version>` and that `Changes` has a stamped entry for
   that version, builds the tarball with Bun 1.4.5 (`bun install --frozen-lockfile`, `bun
   pm pack`), fails if it holds `src/`, `test/` or `bunfig.toml`, and publishes exactly
   that tarball with `npm publish --access public` through OIDC: no token, provenance
   attached by npm. A failed publish job is re-run from the same tag.
7. **Check and announce:** the publish run is green;
   `npm view @getty/agent-bun-runtime@0.2.0 dist.tarball` answers, the package page shows
   the provenance; install it into a scratch consumer, bundle and run one hook through a
   starter. Then the GitHub release for `v0.2.0` with the `Changes` entry, naming the
   tagged commit, the green pull request run, the green push CI run on `main` and the
   publish run.

Not part of this release: a GitHub environment with a reviewer in front of the publish
job. Getty decided to add it after the consumers' move; until then the tag is the only
gate.

## For consumers: from `v0.1.0` to `v0.2.0`

Nothing breaks for a consumer that only bumps: `contractVersion` stays 1, `gettyBun`
without `platforms` is valid as before, and the starter commands of 0.1.0 behave as
before. What changes on a bump, and what to adopt:

1. **Bump and re-render.** `.claude/skilletor.json`: `"ref": "v0.2.0"`;
   `@getty/agent-bun-runtime` `0.2.0` exactly in `devDependencies`; `bun install`, commit
   `bun.lock`; `skilletor sync --scope project`; copy the rendered starters into
   `bootstrap/` again: the pin block now has seven target lines (the two macOS targets),
   so both starters change even with `bun_version` still 1.4.5. Rebuild the bundled entry
   (`bun build --target=bun`). Codex asks users to review the hooks again when the
   plugin's scripts change.
2. **Drift check** (skill `getty-bun-install`, "Check the copy in CI"): add the `cmp` of
   `bootstrap/getty-bun.cmd` if the plugin ships it, and the `# platforms` check if it
   declares platforms.
3. **Starter behavior that changes without a line of consumer code:**
   - x64 hosts take an existing x64 slot without reading the CPU (starter cost on Linux
     about 4 ms over Bun instead of about 28 ms on the development host);
   - `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` reaches the entry and its children (k46): a
     non-bundled `.ts` entry no longer writes `.pile` files into the user's cache;
     bundled entries were never cached. Child processes must keep the variable
     (`dependencies-and-execution.md`);
   - an interrupted download resumes from `<GETTY_HOME>/runtimes/bun/.downloads/`, and a
     killed `getty-bun.sh` leaves no `curl`/`wget` running;
   - entry arguments beginning with `-` pass through `getty-bun.ps1` too (except a lone
     leading `--`, which Bun consumes; on Windows a lone `-` and anything beginning with
     `-:`, which PowerShell's `-File` can reject; through the polyglot from a PowerShell
     hook shell also `--%` and a `-` argument containing a blank, which arrive lost or
     split).
4. **New, opt-in:**
   - `run-ready <entry>` for hot hooks with short timeouts (loadguard `PreToolUse` 5 s):
     exits 0 without installing while the slot is missing; keep one `SessionStart` hook
     with `run` or `ensure` and timeout 600 that installs.
   - `onFailure: "silent"` in `main()` for guards that must stay invisible on broken
     input (exit 0, nothing on stdout, one stderr line).
   - `gettyBun.platforms` plus `vars.bun_platforms` (for example `["linux"]` for
     loadguard): on other platforms the starters exit 0 without downloading Bun; replaces
     a `uname` guard in the hook line.
   - macOS: `darwin-x64` and `darwin-aarch64` (skilletor and agent-irc releases wait on
     this).
   - Claude Code on Windows: ship `bootstrap/getty-bun.cmd` and use the shell-form line
     `. "${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.cmd" run dist/hook.js claude-code; exit $LASTEXITCODE`
     in `hooks/hooks.json` (ADR 0010; skill `getty-bun-install`). Plugins that serve Claude
     Code only on Linux and macOS keep their `sh` lines. Commit `.gitattributes` with
     `bootstrap/getty-bun.cmd text eol=lf` (or `* text=auto eol=lf`): with CRLF, bash and
     dash end with exit 2, which Claude Code reads as a block on every call; the drift check
     tests `git check-attr eol bootstrap/getty-bun.cmd` = `lf`.
   - A long-lived stdio server (MCP) under the starter, through **`run-mcp`**, never `run`
     or `run-ready`: `sh "${CLAUDE_PLUGIN_ROOT}/bootstrap/getty-bun.sh" run-mcp
     dist/server.js <host>`, plus a `SessionStart` command hook `ensure` with timeout 600
     (`contract.md`, "Long-lived stdio server"). Claude Code 2.1.332 blocks an MCP server for
     about 15 minutes after any end before `initialize` (hub-observed), and the MCP start
     runs in parallel to `SessionStart`. So `run-mcp` never installs: with a ready slot it
     runs the server, otherwise it waits up to `GETTY_BUN_MCP_WAIT` (default 20 s) for the
     slot the `ensure` hook installs, and if there is still none it answers as a server
     without tools until end of input. Session 1 has the real server only if the install
     finishes within the wait; the next session has it. The server entry answers
     `initialize` before anything that can fail. Under Codex the locator lives in the
     consumer (`codex.md`) and the declaration carries `env_vars: ["GETTY_HOME",
     "GETTY_BUN_MIRROR"]`. Not on Windows (`k13`).
   - Offline without a slot, a hook through `run` or `ensure` ends with exit 1 and one
     `getty-bun:` line; Codex drops a failed start hook's output silently. `run-ready`
     exits 0 there, an MCP server under `run-mcp` gets the stub.
   - Windows options in entry arguments: only `-x`, `--name` or `--name=value`, without
     blanks (the limits above are the reason). The rule binds only on Windows.
5. **Per consumer:**
   - **skilletor:** bump; Claude Code on Windows through the polyglot (F2); CLI flags on
     Windows pass through `getty-bun.ps1` (F4); macOS (F5); the background sync keeps
     `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0` and starts with the isolation flags.
   - **loadguard:** bump; `onFailure: "silent"` (L1; Invariant 1 can return to exit 0);
     `run-ready` on `PreToolUse` and `UserPromptSubmit` with 5 s (L2); `platforms:
     ["linux"]` instead of the `uname` guard (L4); the watcher as a detached child
     (`dependencies-and-execution.md`). The latency gate (L3) is measured by the hub on
     the test host after the bump.
   - **agent-irc:** bump; the server line through `run-mcp` (not `run`) with a
     `SessionStart` `ensure` hook, timeout 600 (G2, G3, K9); the server answers
     `initialize` first and follows the lifetime rules of `contract.md` (EOF, EPIPE, the
     first signal counts, cleanup within about 0.5 s, exit 0 or 128+n); `gettyBun`
     without an SDK dependency; under Codex the `sh -c` locator with `run-mcp` and
     `env_vars: ["GETTY_HOME", "GETTY_BUN_MIRROR"]` (G5, K9); macOS (F5). Windows stays off
     (G4).

## Not in 0.2.0

The Hermes codec, MCP helpers in the SDK, a Windows MCP launcher and the job object
(`k13`), `k28`.
