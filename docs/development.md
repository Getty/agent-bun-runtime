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
