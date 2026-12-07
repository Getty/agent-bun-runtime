# agent-bun-runtime: the daily upgrade

`src/upgrade-cli.ts` keeps a user's Claude Code, its plugins and skilletor current through
their own CLIs, once a day. The package exports it in two parts: `./upgrade` is the core
(`runUpgrade`, `formatReport`, `schedulePlan`, `scheduledCommand`, `pathForSchedule`), and
`./upgrade-cli` is the command line (`cli`, `bunRunner`). A plugin bundles them from
`@getty/agent-bun-runtime` and runs the bundle through its getty-bun starter; there is no
starter command of its own. The plugin's entry calls `cli` itself, since importing
`./upgrade-cli` runs nothing:

```ts
import { cli } from "@getty/agent-bun-runtime/upgrade-cli";
process.exit(await cli(process.argv.slice(2)));
```

## What a run does

```
upgrade-cli.js [--no-plugins] [--schedule[=HH:MM]] [--remove]
```

Without `--schedule` or `--remove` it runs these steps, in order:

| Step | Command | Fails the run when |
|---|---|---|
| `claude auth` | `claude auth status --json` | never: a lapsed login or one that expires within 5 days is a warning with the date, an unreadable answer a warning too |
| `claude update` | `claude update` | the command fails |
| `marketplace update` | `claude plugin marketplace update` | the command fails |
| `plugin update <id>` | `claude plugin update <id> --scope user`, for each enabled user-scope plugin except built-in ones | the command fails |
| `skilletor sync` | `skilletor sync --scope user`, or, without `skilletor` on PATH, the same through the skilletor plugin's own starter | the command fails; a source that is not trusted yet is a warning |

A missing `claude` fails the run and reports the plugin step as skipped. `--no-plugins`
leaves out the marketplace and plugin steps. A run prints a timestamp line, then one line
per step on stdout, one line per changed version (built-in plugins have none) and
`upgrade: ok`, `upgrade: ok with warnings` or `upgrade: FAILED`. Exit 0 when no step failed, 1 when one
did, 2 on bad usage.

The same text goes to `$GETTY_HOME/logs/upgrade.log` (default `~/.getty/logs/upgrade.log`).
The log keeps only its last 256 KiB.

## The schedule

`--schedule[=HH:MM]` installs a daily run at that local time (default 04:00); `--remove`
takes it away again: it stops the schedule, deletes the files below and, on Linux, runs
`systemctl --user daemon-reload`. On Linux and macOS, when none of the files is there,
`--remove` says `upgrade: no schedule to remove` and does nothing. Per OS:

| OS | Scheduler | Files |
|---|---|---|
| Linux | systemd user timer `getty-bun-upgrade.timer` | `~/.config/systemd/user/getty-bun-upgrade.{service,timer}` |
| macOS | launchd agent `com.getty.getty-bun-upgrade` | `~/Library/LaunchAgents/com.getty.getty-bun-upgrade.plist` |
| Windows | Task Scheduler task `getty-bun-upgrade` | none |

What to know about it:

- **PATH.** systemd and launchd start the run with a minimal PATH that usually lacks
  `claude` (the native installer puts it in `~/.local/bin`). `--schedule` writes the PATH
  of the shell that runs it into the unit (`Environment=`) or the plist
  (`EnvironmentVariables`), without the entries below a `.claude/plugins/cache/` (or
  `$CLAUDE_CONFIG_DIR/plugins/cache/`) directory: inside a Claude session PATH holds the
  `bin/` of each plugin's versioned cache directory, and an old one stays on disk after a
  plugin update. The run then finds skilletor through the installed skilletor plugin.
  Run `--schedule` again after `claude` or `skilletor` moved.
  A Windows task cannot carry a PATH this way: it most likely gets the PATH stored for
  the user and the system, not the PATH of the installing shell, so a directory added
  only in a shell session or profile is missing there (not checked on Windows).
- **What runs.** When the CLI lies below a `bootstrap/getty-bun.sh` (Windows:
  `getty-bun.ps1`), the schedule runs it through that starter, so a Bun bump or a removed
  Bun version does not break it. Otherwise it pins the Bun of the installing run by path
  and says so on stderr. Both paths go stale when the directory they live in is replaced,
  for example by a plugin update into a new versioned cache directory.
- **Linux sessions.** A user timer runs only while the user has a session, unless linger
  is on. `--schedule` checks `loginctl show-user <user> -p Linger` and, when it is off,
  prints the command that turns it on (`loginctl enable-linger <user>`). It does not run
  it.
- **Windows.** The run command may have at most 261 characters (Microsoft's page on
  `schtasks /Create` says 262 for `/TR`; 261 is the limit schtasks' error is reported to
  name, not checked on Windows). A longer command stops `--schedule` with one line and
  exit 1 before `schtasks` runs. A task created this way most likely runs only while the
  user is logged on, a missed time is not caught up, and `powershell.exe` shows a console
  window for the length of the run (from schtasks' defaults; not checked on Windows).
- **skilletor scope.** The scheduler starts the run outside any project (systemd: the
  home directory). `skilletor sync` would take that directory as a project, so the run
  syncs the user scope only (`--scope user`); project scopes stay as they are until
  `skilletor sync` runs inside the project.
