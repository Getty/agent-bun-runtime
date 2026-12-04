# 0015: YAML and requirements are part of the runtime, as the export `./config`

Status: accepted, 2026-12-04 (owner decision: YAML belongs in the runtime on `Bun.YAML`,
and requirements are integrated there; brief `docs/briefs/2026-12-04-sdk-yaml.md` in the hub
`agent-developer`). The reading of "requirements" below is the hub's; where the owner means
something else, the `requires:` shape changes in a minor release and the YAML part does not.

## Context

Getty's guideline is YAML for what people read and edit. Bun 1.4.5 has `Bun.YAML.parse` and
`Bun.YAML.stringify` built in (hub finding `docs/2026-12-03-mcp-yaml.md`), so a consumer
needs no parser and a bundle carries none. skilletor reads its bundles with its own subset
parser that refuses anchors, aliases and tags; the full parser accepts them, accepts a
repeated key and keeps the last value, and returns an array for several documents.

Measured on Bun 1.4.5 (Linux x64) for this decision: every `SyntaxError` of `Bun.YAML.parse`
carries `line`, `column`, `originalLine`, `originalColumn`, and they are the same four
numbers for every input: they are the position of the JavaScript call to `Bun.YAML.parse`
in the calling source, not of the YAML. The hub's probe saw "wrong" numbers for this reason.
The message holds no position either.

## Decision

- **One more export, `@getty/agent-bun-runtime/config`**, same package, same version, same
  tag, no dependency. It imports only `errors.ts` inside the package; nothing imports it, so
  a hook bundle does not carry it (`test/config/package.test.ts`). Modules: `yaml.ts`
  (parse, read, stringify, `ConfigError`, the strict scan), `requires.ts` (the `requires:`
  block), `config.ts` (the export list).
- **`ConfigError extends AgentRuntimeError`**, codes `CONFIG_INVALID` and `CONFIG_UNREADABLE`
  and stage `"config"` are added to the unions (they "may gain members in a minor release").
  `AgentRuntimeError.name` is typed `string` instead of the literal so the subclass can
  name itself; the value for `AgentRuntimeError` is unchanged. `main()` is not involved: the
  module is for the consumer's own code. `ConfigError` carries `file`, `line`, `column`,
  `path`, `reason`; the message starts with the place.
- **Syntax-error positions are found, not taken.** The module parses growing line prefixes
  from the end for the longest one that parses (the failing line is the next), then growing
  character prefixes of that line (the column). It runs only after a failure, costs at most one
  parse per line (quadratic in the size of the text), and gives no position above 2000 lines. The line is where the
  construct that cannot be completed starts (an unclosed `[` reports its own line); the
  tests pin the cases. A position from Bun is not used. If Bun later reports real
  positions, `locateSyntaxError` is the one place to change.
- **Strict mode is a scan, not a second parser.** It runs on text Bun accepted and follows
  block mappings (by indent and `- ` markers), flow collections, quoted scalars and skips
  block and multi-line plain scalars. Rules, each selectable: `duplicateKeys`, `anchors`
  (anchors, aliases, merge keys), `tags`, `multiDocument`, `complexKeys` (`? key`, which the
  duplicate check cannot follow). `strict: true` is all five, the object form exactly the
  listed ones. Duplicate keys compare the unquoted key text, so `a` and `"a"` collide as
  they do in the parsed object.
- **Requirements are a declared block checked by the runtime.** A consumer writes `requires:`
  in its YAML configuration; `parseRequirements` validates it (unknown keys, hosts,
  platforms, ranges, patterns and program names are errors, so a typo is not "nothing
  required"); `checkRequirements` returns findings `name`, `ok|missing|warn`, `detail` and
  `formatFindings` prints the `ack-doctor` format `name<TAB>status<TAB>detail`. Keys:
  `runtime.contractVersion` (equal), `bun` (range against `Bun.version`), `host`, `platform`,
  `env` (set, optional pattern), `tools` (on PATH, optional version range). Ranges go to
  `Bun.semver.satisfies`, which answers `true` for `>=foo`; a range is therefore matched
  against a plain comparator grammar first. A tool's version is the first `x.y[.z]` in the
  output of `--version` (or its `versionArgs`), padded to three parts. No finding contains
  an environment value. A tool name is a bare program name (no path), so a configuration
  cannot make the check run an arbitrary path.
- **Synchronous and side-effect free on import.** `readYamlFile` reads with `node:fs`; the
  one process the check starts is a `--version` call of a tool the configuration names and
  PATH resolves, with a 5 second limit.
- **The kit** gets `yamlDir`, `writeYaml` (LF or CRLF, with or without BOM) and `withCrlf`,
  so a consumer tests the shapes a Windows editor produces. `CONTRACT_VERSION` now lives in
  `requires.ts`; `./testing` re-exports it.

## Consequences

- skilletor can replace its subset parser by `parseYaml(text, { strict: true })` and keep
  its refusals; that migration is its own change.
- Windows: CRLF, BOM and file names are covered by tests that run wherever the suite runs;
  they ran on Linux here. The tool probe through `.cmd` shims on Windows is not checked.
- Not decided here: YAML for the starters or the pin block (they stay POSIX-sh readable),
  and a schema language for consumer configurations beyond `requires:`.
