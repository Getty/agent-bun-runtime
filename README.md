# agent-bun-runtime

Getty's Bun runtime for agent plugins, `getty-bun` for short
([ADR 0008](docs/adr/0008-repository-and-package-name.md)): starters that put one exact,
checksum-verified Bun on the user's machine and run a plugin's TypeScript with it, and an
SDK with the hook codecs for Codex and Claude Code. The starters need no Bun or Node
beforehand.

## Install

A plugin installs the consumer skills with skilletor, pinned to the release tag:

```json
{
  "sources": {
    "agent-bun-runtime": {
      "git": "https://github.com/Getty/agent-bun-runtime",
      "ref": "v0.3.2",
      "path": "skills"
    }
  },
  "install": {
    "skills": [
      "getty-bun@agent-bun-runtime",
      "getty-bun-integration@agent-bun-runtime",
      "getty-bun-install@agent-bun-runtime"
    ]
  },
  "vars": { "bun_version": "1.4.5" }
}
```

`"path": "skills"` keeps the source to that directory, so the team's own skills under
`.claude/` are not offered. The template has no default `bun_version`: a plugin pins it.

The SDK is on npm as `@getty/agent-bun-runtime`.

## First hook

```ts
import { main } from "@getty/agent-bun-runtime";
import { claudeCode } from "@getty/agent-bun-runtime/claude-code";

process.exit(await main({ codec: claudeCode, handler }));
```

Consumers bundle the SDK into their entry (`bun build --target=bun`,
[ADR 0003](docs/adr/0003-bundled-entry.md)); the hook command runs it through the starter,
`getty-bun.sh run <entry> [args...]`. For Codex the codec is `codex` from
`@getty/agent-bun-runtime/codex`; one entry for both hosts:
[docs/sdk.md](docs/sdk.md#the-claude-code-codec).

## More

- **The SDK**, [docs/sdk.md](docs/sdk.md): a hook `main()` with context, typed errors and
  effects, and the codecs for Codex and Claude Code; a codec for Hermes is planned.
  [Public API](docs/sdk.md#public-api), [entry pattern](docs/sdk.md#entry-pattern), the
  [Codex](docs/sdk.md#the-codex-codec) and [Claude Code](docs/sdk.md#the-claude-code-codec)
  codecs, [exit codes](docs/sdk.md#exit-codes), [stdin](docs/sdk.md#stdin) and
  [stdout](docs/sdk.md#stdout), the
  [test kit](docs/sdk.md#testing-a-hook-gettyagent-bun-runtimetesting) and
  [configuration](docs/sdk.md#configuration-yaml-and-requirements-gettyagent-bun-runtimeconfig);
  from 0.3.2 the [daily upgrade](docs/upgrade.md) of Claude Code, its plugins and skilletor.
- **The starters**, [bootstrap/README.md](bootstrap/README.md): `getty-bun.sh` (POSIX
  `sh`, Linux and macOS) and `getty-bun.ps1` (Windows PowerShell 5.1 and PowerShell 7)
  put the Bun into `~/.getty/runtimes/bun/<version>/<target>/` and run a plugin's
  TypeScript with it. To unpack Bun, `getty-bun.sh` takes the first of Info-ZIP `unzip`,
  `bsdtar` and `python3` it finds, and from 0.3.1, with none of them, Info-ZIP `unzip`
  from the distribution's own package, fetched for the install only (Debian and Ubuntu;
  Fedora and the RHEL family not as root). Delivered to plugins as the skilletor template
  `getty-bun-install`. Version table, pin block, slot and receipt, install lock, the POSIX
  and Windows starters, the `getty-bun.cmd` polyglot.
- **The consumer skills**, [skills/](skills/): `getty-bun` (working with the runtime),
  `getty-bun-integration` (building a plugin on it: the contract and the SDK) and
  `getty-bun-install` (the template that renders the pinned starters for a plugin).
- [Developing](docs/development.md): build, typecheck, test and pack from a checkout.
- Status, plan and phases: [docs/plan.md](docs/plan.md); released versions:
  [Changes](Changes); decisions: [docs/adr/](docs/adr/).

## License

Artistic License 2.0, see [LICENSE](LICENSE).
