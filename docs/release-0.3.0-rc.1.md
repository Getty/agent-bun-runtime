# Release checklist: 0.3.0-rc.1

The first release candidate of 0.3.0 of `@getty/agent-bun-runtime`. Decided by the owner on
2026-12-05: the test-release line. The runtime ships as `0.3.0-rc.1` on npm under the
dist-tag `next`, not `latest` (`latest` stays `0.2.2`); after the consumers have run on it,
the line goes to 1.0. Built on branch `release-0.3.0-rc.1` from `main` at `7851521`. Nothing
here is done by an agent without the owner's explicit go: the pull request, the merge into
`main`, the tag, the GitHub release and npm are behind the publish gate.

No starter, pin, version table or hook-bundle change relative to 0.2.2: the pin stays Bun
1.4.5 and `contractVersion` stays 1.

## What 0.3.0-rc.1 contains

- **`@getty/agent-bun-runtime/config`** (ADR 0015): YAML on `Bun.YAML` with strict mode and
  `ConfigError` positions, and the `requires:` block (`parseRequirements()`,
  `checkRequirements()`, `formatFindings()`, `requirementsMet()`).
- **`@getty/agent-bun-runtime/testing`** (ADR 0013): the test kit for consumers
  (`sandbox()`, `starter()`, `run()`, `hostInput()`, `conformance()` and the rest); test
  files only, `"sideEffects": false`.
- **The starters keep the user's environment** (ADR 0014): `GETTY_BUN_ORIG_<name>` and
  `GETTY_BUN_ENV_SAVED=1`, and `restoreUserEnv(env)` in the SDK.
- **The version line:** `Changes` stamps `0.3.0-rc.1`; `publish.yml` publishes a version with
  a `-` under `--tag next`, any other under `latest`, and its tag/`Changes` check accepts
  the dots of the version literally.
- The shipped docs' skilletor `"ref"` examples (`README.md`, `skills/getty-bun-install/SKILL.md`,
  `skills/getty-bun-integration/references/contract.md`) name `v0.3.0-rc.1`, as
  `test/release-ref.test.ts` demands.

## Evidence (2026-12-05, Bun 1.4.5, Linux x64, on the branch)

| Check | Result |
|---|---|
| `bun install --frozen-lockfile` | clean, `bun.lock` unchanged |
| `bun run typecheck` | clean |
| `bun test ./test/` | 1169 pass, 75 skip, 0 fail |
| `bun bootstrap/render-pin.ts ... --check`, `bun bootstrap/render-template.ts --check` | pass, no re-render needed |
| `bun pm pack` | `getty-agent-bun-runtime-0.3.0-rc.1.tgz`, 74 KB; `dist/config.*` and `dist/testing/*` present; no `src/`, `test/` or `bunfig.toml` |
| `package.json` | `"sideEffects": false`, `exports` for `./config` and `./testing` point into `dist/` |
| `publish.yml` shell, dry run (npm stubbed) | `v0.3.0-rc.1` passes and gets `--tag next`; `0.2.2` gets no tag; a wrong tag and a missing `Changes` entry fail |

Not checked here: the CI legs on macOS, arm64 and Windows (the pull request run), and the
publish job itself (OIDC, provenance). A consumer's `abr-matrix` run warns that its SDK is
not 0.3.0 until it bumps: expected.

## Order

1. Pull request from `release-0.3.0-rc.1`: every job of every leg green on the head, both
   reviewers approved.
2. **Merge** into `main` (Getty). The commit `main` points at is the commit that gets tagged.
3. Push CI on `main`: every job green.
4. **Tag and push** (cai-admin): `git tag -a v0.3.0-rc.1 -m "0.3.0-rc.1" <commit>`,
   `git push origin v0.3.0-rc.1`.
5. **The workflow publishes** (`publish.yml`, file name unchanged: the trusted publisher
   knows it): a version with `-` goes out as `--tag next`. A failed job is re-run from the
   same tag.
6. **Check:** the publish run is green; `npm view @getty/agent-bun-runtime dist-tags` shows
   `next: 0.3.0-rc.1` and `latest: 0.2.2`; the package page shows the provenance. Then a
   GitHub release marked pre-release for `v0.3.0-rc.1`.

## For consumers

- Pin exactly: `"@getty/agent-bun-runtime": "0.3.0-rc.1"` in `devDependencies`; install
  with `bun add @getty/agent-bun-runtime@next` (then pin the version it wrote).
- `.claude/skilletor.json`: `"ref": "v0.3.0-rc.1"`; `bun install`, commit `bun.lock`,
  `skilletor sync --scope project`, rebuild the bundled entry.
- Nothing breaks on the bump; `contractVersion` is 1 and the starters change only by the
  environment handling of ADR 0014.

## Not in this release

The 1.0 decision, and everything the consumers' runs of the candidate turn up: the follow-up
entries go under `{{$NEXT}}` in `Changes`.
