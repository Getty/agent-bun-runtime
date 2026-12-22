# Developing agent-bun-runtime

Building and checking the SDK from a checkout.

```sh
bun install --frozen-lockfile
bun run typecheck      # tsc over src/ and test/
bun run test           # bun test ./test/ (a bare test/ also matches bootstrap/test)
bun run build          # dist/; bun pm pack runs it as prepack
bun pm pack --dry-run  # dist/, docs/sdk.md, docs/upgrade.md, README.md, LICENSE, package.json
```

Dev dependencies: `typescript` (typecheck, JavaScript and declarations) and `@types/bun`
(types of the Bun APIs, pinned to the Bun pin). `tsc` starts with `#!/usr/bin/env node`;
`bunfig.toml` (`[run] bun = true`) makes `node` resolve to Bun in the scripts and in the
prepack of `bun pm pack`, so all of the above need only the pinned Bun, also where a
Node is installed. Executed on Linux only (Bun 1.4.5, linux-x64-baseline): with no
`node` on PATH, and with a failing `node` first on PATH. CI cannot show it on Windows:
`windows-latest` has a Node on PATH.

## Release checklist

The order for a release `X.Y.Z` (0.3.5 is the model; the `release-*.md` files describe
older releases and stay as they were). Tagging and publishing need the owner's go.

1. **Stamp commit:** `package.json` `version`; the version line in `Changes` with a new
   `{{$NEXT}}` above it; the release numbers in `README.md`, `docs/plan.md` and `skills/`;
   then `bun bootstrap/render-launcher.ts`, because `install.sh` and `install.ps1` carry the
   release number.
2. **The `Changes` section is the text of the GitHub release:** `publish.yml` copies
   everything between this version's line and the next one. Read it as release notes before
   tagging.
3. **`main`** holds the stamp commit and its push CI is green on every job.
4. **Tag and push:** `git tag -a vX.Y.Z -m "X.Y.Z" <commit>`, `git push origin vX.Y.Z`.
5. **`publish.yml` does the rest:** it checks tag, `package.json`, `Changes`, that the commit
   is on `origin/main`, the rendered installers, the types and the SDK tests, publishes to
   npm, then **creates the GitHub release** with the notes and `install.sh` and
   `install.ps1` as assets. A version with a hyphen goes to npm's `next`
   and becomes a pre-release; any other becomes `latest` in both places. Do not create the
   release by hand, before or after: the `release` job fails when one exists for the tag.
6. **When a job fails:** for a transient failure "Re-run failed jobs" ("Re-run all jobs" stops
   at the npm publish once the version is on npm). When the `release` job fails because a
   release exists for the tag, that release has to be deleted first. An error in the tagged
   tree needs a fix on `main` and a new tag.
7. **Check:** the run is green; `npm view @getty/agent-bun-runtime dist-tags`;
   `gh release view vX.Y.Z` lists both assets; for a stable release
   `https://github.com/Getty/agent-bun-runtime/releases/latest/download/install.sh` serves
   `X.Y.Z`.
8. **Hand-written notes** (the CI runs, the publish run) are added afterwards with
   `gh release edit vX.Y.Z --notes-file <file>`. That replaces the whole text, so start from
   `gh release view vX.Y.Z --json body --jq .body`. The assets stay.
