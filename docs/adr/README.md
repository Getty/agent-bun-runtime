# Architecture decisions

One file per decision. Status is `accepted` (owner decision or phase 0 call) or
`proposed` (waits for the owner). A later ADR supersedes an earlier one; nothing is
edited in place except the status line.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-layout-and-delivery.md) | One repository, two products; bootstrap delivered as a skilletor template | accepted, repository name superseded by 0008 |
| [0002](0002-install-on-demand.md) | The starter installs on demand under the OS lock; the SDK never installs | accepted, partly superseded by 0007 |
| [0003](0003-bundled-entry.md) | Consumers ship a bundled entry; no `bun install` on user machines | accepted |
| [0004](0004-one-starter-per-os.md) | POSIX `sh` and PowerShell starters, Windows from phase 1 | accepted |
| [0005](0005-bun-pin-and-version-table.md) | Version table, signature check, MVP targets, pin 1.4.5 (confirmed 2026-11-25) | accepted |
| [0006](0006-npm-distribution.md) | The SDK package on npm, public, Artistic-2.0, trusted publishing | accepted, package name superseded by 0008, git-commit pin superseded by 0009 |
| [0007](0007-starter-rules-after-phase-1.md) | Never 2 for the starter's own failures, the entry's code passes through; hook timeout above the lock wait plus one download | accepted |
| [0008](0008-repository-and-package-name.md) | Repository `Getty/agent-bun-runtime`, package `@getty/agent-bun-runtime`; `getty-bun` stays the runtime's short name | accepted, git-commit pin superseded by 0009 |
| [0009](0009-first-release-claude-code-and-consumer-skills.md) | 0.1.0 carries the Claude Code codec and the consumer skills; consumers take npm; the public interface of 0.1.0 | accepted, "all effects are JSON" amended by 0012 |
| [0010](0010-claude-code-on-windows-cmd-polyglot.md) | Claude Code on Windows through a dot-sourced `.cmd` polyglot that runs `getty-bun.ps1`; no native shim | accepted |
| [0011](0011-release-0.2.0-interface.md) | 0.2.0: slot-first target, transpiler cache `0`, `run-ready`, resumable download, `-` arguments on Windows, macOS, `gettyBun.platforms`, `onFailure: "silent"`, the long-lived stdio server entry | accepted |
| [0012](0012-release-0.2.1-compaction-and-tool-batch.md) | 0.2.1: effect `compaction-instructions` (plain text on Claude Code `PreCompact`), placement `tool-batch-result` (`PostToolBatch`) | accepted |
| [0013](0013-test-kit-in-the-sdk.md) | The test kit is the SDK export `./testing`, isolated from the hook path; the bootstrap harness is copied with a drift test, not shared | accepted |
| [0014](0014-starter-keeps-the-user-environment.md) | The starters keep the user's values of the removed variables as `GETTY_BUN_ORIG_<name>`; the SDK's `restoreUserEnv(env)` puts them back for a target the entry starts | accepted |
| [0015](0015-yaml-and-requirements-in-the-runtime.md) | YAML on `Bun.YAML` and the `requires:` block are the SDK export `./config`; syntax-error positions are found by prefix probing because Bun's are the call site's | accepted |
| [0016](0016-distribution-unzip-fallback.md) | Without an extractor the POSIX starter names the package command and, not as root on dnf, fetches Info-ZIP `unzip` from the distribution's package into staging only, signature-checked, bounded by a time limit per install (lock wait + 270 s) and under the download's watch | accepted, implemented in 0.3.1 |
| [0017](0017-user-launcher-on-path.md) | A user launcher `getty-bun` on PATH for skills and tools, installed by `install.sh` / `install.ps1` into `<GETTY_HOME>/bin`, generated from the starters, one Bun pin per launcher, `.cmd` and PowerShell on Windows; `contractVersion` stays 1 | accepted |
