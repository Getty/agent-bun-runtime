// The daily upgrade: Claude Code, its plugins and skilletor, through their own CLIs.
// One core for every OS; only the schedule (schedulePlan) differs per platform.
// Nothing here is skipped silently: a missing tool or a failed step makes the run fail.
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export type StepStatus = "ok" | "warn" | "failed" | "skipped";

export interface RunResult {
  code: number;
  out: string;
}

/** Runs one command; never throws. A command that cannot start is code 127. */
export type Runner = (cmd: string, args: string[]) => Promise<RunResult>;

export interface StepReport {
  name: string;
  status: StepStatus;
  detail: string;
}

export interface UpgradeReport {
  steps: StepReport[];
  versionsBefore: Record<string, string>;
  versionsAfter: Record<string, string>;
  ok: boolean;
}

export interface UpgradeOptions {
  run: Runner;
  /** Skip the plugin updates (claude update and skilletor sync still run). */
  noPlugins?: boolean;
  /** Is the tool on PATH? Defaults to asking the runner. */
  has?: (cmd: string) => Promise<boolean>;
  /** Defaults to process.platform; picks the starter the skilletor fallback runs. */
  platform?: string;
  /** Defaults to new Date(); the login expiry is measured from it. */
  now?: Date;
}

interface PluginEntry {
  id: string;
  version?: string;
  scope?: string;
  enabled?: boolean;
  installPath?: string;
}

const lastLine = (s: string): string => s.trim().split(/\r?\n/).pop() ?? "";

export function parsePluginList(json: string): PluginEntry[] {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  return v.filter((e): e is PluginEntry => typeof e?.id === "string");
}

/** A plugin built into Claude Code: no marketplace, no version, nothing to update or report. */
export const isBuiltin = (id: string): boolean => id.endsWith("@builtin");

/** The plugins worth updating: enabled ones, user scope, each id once; built-in ones have no marketplace. */
export function pluginsToUpdate(list: PluginEntry[]): string[] {
  const ids = list
    .filter((e) => e.enabled !== false && (e.scope ?? "user") === "user" && !isBuiltin(e.id))
    .map((e) => e.id);
  return [...new Set(ids)];
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Reads `claude auth status --json`. A logged-out claude exits 1 with the same JSON, so the
 * exit code says nothing; the runner mixes stdout and stderr, so the JSON is cut out first.
 * The detail is built from loggedIn, authMethod and loginExpiresAt only; nothing between the
 * first "{" and the last "}" (where email and organization sit) is quoted. The unreadable case
 * quotes the last line outside that span, which is whatever claude printed there.
 */
export function authStatus(out: string, now: Date): { status: StepStatus; detail: string } {
  const from = out.indexOf("{");
  const to = out.lastIndexOf("}");
  const span = from >= 0 && to > from;
  let v: unknown;
  try {
    v = span ? JSON.parse(out.slice(from, to + 1)) : undefined;
  } catch {
    v = undefined;
  }
  // the fallback detail quotes what surrounds the JSON, never the JSON itself
  const rest = span ? out.slice(0, from) + out.slice(to + 1) : out;
  const unread = { status: "warn" as const, detail: `could not read claude auth status: ${lastLine(rest) || (span ? "unexpected JSON" : "no output")}` };
  if (typeof v !== "object" || v === null) return unread;
  const a = v as { loggedIn?: unknown; authMethod?: unknown; loginExpiresAt?: unknown };
  const login = "run: claude auth login";
  if (a.loggedIn === false) return { status: "warn", detail: `not logged in; ${login}` };
  if (a.loggedIn !== true) return unread;
  if (a.loginExpiresAt == null) {
    return typeof a.authMethod === "string" ? { status: "ok", detail: `logged in (${a.authMethod}), no expiry` } : unread;
  }
  const at = typeof a.loginExpiresAt === "string" ? Date.parse(a.loginExpiresAt) : Number.NaN;
  if (Number.isNaN(at)) return unread;
  const day = new Date(at).toISOString().slice(0, 10);
  if (at <= now.getTime()) return { status: "warn", detail: `login expired ${day}; ${login}` };
  if (at - now.getTime() < 5 * DAY) return { status: "warn", detail: `login expires ${day}; ${login}` };
  return { status: "ok", detail: `logged in until ${day}` };
}

async function versionOf(run: Runner, cmd: string): Promise<string> {
  const r = await run(cmd, ["--version"]);
  return r.code === 0 ? lastLine(r.out) : "unknown";
}

export async function runUpgrade(opts: UpgradeOptions): Promise<UpgradeReport> {
  const { run } = opts;
  const has = opts.has ?? (async (c: string) => (await run(c, ["--version"])).code !== 127);
  const steps: StepReport[] = [];
  const versionsBefore: Record<string, string> = {};
  const versionsAfter: Record<string, string> = {};
  const add = (name: string, status: StepStatus, detail: string): void => {
    steps.push({ name, status, detail });
  };

  const haveClaude = await has("claude");
  const haveSkilletor = await has("skilletor");

  if (!haveClaude) {
    add("claude update", "failed", "claude is not on PATH");
    add("plugins", "skipped", "claude is not on PATH");
  } else {
    // a lapsed login makes every later claude step fail in the night; say so before them
    const auth = authStatus((await run("claude", ["auth", "status", "--json"])).out, opts.now ?? new Date());
    add("claude auth", auth.status, auth.detail);
    versionsBefore.claude = await versionOf(run, "claude");
    const u = await run("claude", ["update"]);
    add("claude update", u.code === 0 ? "ok" : "failed", lastLine(u.out));

    if (opts.noPlugins) {
      add("plugins", "skipped", "disabled by --no-plugins");
    } else {
      const m = await run("claude", ["plugin", "marketplace", "update"]);
      add("marketplace update", m.code === 0 ? "ok" : "failed", lastLine(m.out));
      const listed = await run("claude", ["plugin", "list", "--json"]);
      const entries = listed.code === 0 ? parsePluginList(listed.out) : [];
      if (listed.code !== 0) add("plugin list", "failed", lastLine(listed.out));
      for (const e of entries) if (!isBuiltin(e.id)) versionsBefore[e.id] = e.version ?? "unknown";
      for (const id of pluginsToUpdate(entries)) {
        const r = await run("claude", ["plugin", "update", id, "--scope", "user"]);
        add(`plugin update ${id}`, r.code === 0 ? "ok" : "failed", lastLine(r.out));
      }
      const after = await run("claude", ["plugin", "list", "--json"]);
      for (const e of parsePluginList(after.out)) if (!isBuiltin(e.id)) versionsAfter[e.id] = e.version ?? "unknown";
    }
    versionsAfter.claude = await versionOf(run, "claude");
  }

  // Outside a Claude session the plugin's bin/ is not on PATH: fall back to the plugin's own starter.
  // The user scope only: the default (all) takes the cwd as a project, and a scheduled run starts in $HOME.
  const scope = ["sync", "--scope", "user"];
  let sync: [string, string[]] | null = haveSkilletor ? ["skilletor", scope] : null;
  if (!sync && haveClaude) {
    const listed = await run("claude", ["plugin", "list", "--json"]);
    const sk = parsePluginList(listed.out).find((e) => e.id.startsWith("skilletor@") && e.installPath);
    if (sk?.installPath) {
      const root = sk.installPath.replace(/\\/g, "/");
      sync =
        (opts.platform ?? process.platform) === "win32"
          ? ["powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${root}/bootstrap/getty-bun.ps1`, "run", "dist/skilletor.js", ...scope]]
          : ["sh", [`${root}/bootstrap/getty-bun.sh`, "run", "dist/skilletor.js", ...scope]];
    }
  }

  if (!sync) {
    add("skilletor sync", "failed", "skilletor is not on PATH and no skilletor plugin is installed; install the skilletor plugin and run /reload-plugins");
  } else {
    if (haveSkilletor) versionsBefore.skilletor = await versionOf(run, "skilletor");
    const s = await run(sync[0], sync[1]);
    // skilletor exits 0 when a declared source is not trusted yet and installs nothing from it
    const untrusted = s.out
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("trust:"));
    if (s.code !== 0) add("skilletor sync", "failed", lastLine(s.out));
    else if (untrusted.length > 0) add("skilletor sync", "warn", untrusted.join(" | "));
    else add("skilletor sync", "ok", lastLine(s.out));
    if (haveSkilletor) versionsAfter.skilletor = await versionOf(run, "skilletor");
  }

  return { steps, versionsBefore, versionsAfter, ok: steps.every((s) => s.status !== "failed") };
}

/** One line per step and one per changed version, for the log. */
export function formatReport(r: UpgradeReport): string {
  const out = r.steps.map((s) => `${s.status.padEnd(7)} ${s.name}${s.detail ? ` - ${s.detail}` : ""}`);
  for (const k of Object.keys(r.versionsAfter)) {
    const a = r.versionsBefore[k] ?? "-";
    const b = r.versionsAfter[k];
    if (a !== b) out.push(`changed ${k}: ${a} -> ${b}`);
  }
  const warned = r.steps.some((s) => s.status === "warn");
  out.push(!r.ok ? "upgrade: FAILED" : warned ? "upgrade: ok with warnings" : "upgrade: ok");
  return out.join("\n");
}

export type Platform = "win32" | "linux" | "darwin";

export interface SchedulePlan {
  /** Files to write, path relative to the user's home. */
  files: { path: string; content: string }[];
  /** Commands run before `commands` on install, their failures ignored: they clear an older schedule. */
  reset?: string[][];
  /** Commands that activate the schedule, in order. */
  commands: string[][];
  /** Commands that remove it again. */
  remove: string[][];
  /** Commands run after `remove` and after the files are deleted. */
  removeAfter?: string[][];
}

export interface ScheduleOptions {
  platform: Platform;
  /** The command line the schedule runs, as one argv. */
  command: string[];
  /** HH:MM local time. */
  time?: string;
  name?: string;
  /** PATH for the scheduled run: systemd and launchd start it with a minimal one, without claude or skilletor. */
  path?: string;
  /** Absolute home; launchctl gets an absolute plist path, as nothing expands `~` without a shell. */
  home?: string;
}

const NAME = "getty-bun-upgrade";
/**
 * Microsoft's schtasks /Create page: the /tr "path name must not exceed 262 characters".
 * schtasks' own error text says "cannot be more than 261 character(s)" (not checked here);
 * the smaller number is the limit.
 */
const TR_MAX = 261;

function quoteWin(a: string): string {
  return /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}

// systemd's own word syntax, not sh: double quotes with C escapes; `%` starts a specifier everywhere.
const unitEscape = (a: string): string => a.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%");
const quoteUnit = (a: string): string => (/^[\w@+=:,./-]+$/.test(a) ? a : `"${unitEscape(a)}"`);

const xml = (a: string): string => a.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** HH:MM, 00:00 to 23:59. */
export const isTime = (t: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

export function schedulePlan(o: ScheduleOptions): SchedulePlan {
  const time = o.time ?? "04:00";
  if (!isTime(time)) throw new Error(`time must be HH:MM, got ${time}`);
  const name = o.name ?? NAME;
  if (o.platform === "win32") {
    const tr = o.command.map(quoteWin).join(" ");
    if (tr.length > TR_MAX) {
      throw new Error(`the scheduled command is ${tr.length} characters, schtasks /TR allows ${TR_MAX}: the install path is too long for schtasks`);
    }
    return {
      files: [],
      reset: [],
      commands: [["schtasks", "/Create", "/F", "/SC", "DAILY", "/ST", time, "/TN", name, "/TR", tr]],
      remove: [["schtasks", "/Delete", "/F", "/TN", name]],
      removeAfter: [],
    };
  }
  if (o.platform === "darwin") {
    const label = `com.getty.${name}`;
    const [h, m] = time.split(":").map(Number);
    const args = o.command.map((a) => `    <string>${xml(a)}</string>`).join("\n");
    const env = o.path === undefined ? "" : `\n  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(o.path)}</string></dict>`;
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>${env}
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${m}</integer></dict>
</dict>
</plist>
`;
    const path = `Library/LaunchAgents/${label}.plist`;
    const abs = `${o.home ?? homedir()}/${path}`;
    return {
      files: [{ path, content: plist }],
      // load ignores a changed plist while the old one is loaded
      reset: [["launchctl", "unload", abs]],
      commands: [["launchctl", "load", "-w", abs]],
      remove: [["launchctl", "unload", "-w", abs]],
      removeAfter: [],
    };
  }
  // ExecStart expands $VAR in its arguments, not in the program path; Environment= expands none
  const exec = o.command.map((a, i) => (i === 0 ? quoteUnit(a) : quoteUnit(a).replace(/\$/g, "$$$$"))).join(" ");
  const env = o.path === undefined ? "" : `Environment="PATH=${unitEscape(o.path)}"\n`;
  const service = `[Unit]
Description=getty-bun daily upgrade

[Service]
Type=oneshot
${env}ExecStart=${exec}
`;
  const timer = `[Unit]
Description=getty-bun daily upgrade

[Timer]
OnCalendar=*-*-* ${time}:00
Persistent=true

[Install]
WantedBy=timers.target
`;
  return {
    files: [
      { path: `.config/systemd/user/${name}.service`, content: service },
      { path: `.config/systemd/user/${name}.timer`, content: timer },
    ],
    reset: [],
    commands: [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", `${name}.timer`]],
    remove: [["systemctl", "--user", "disable", "--now", `${name}.timer`]],
    removeAfter: [["systemctl", "--user", "daemon-reload"]],
  };
}

/**
 * The PATH a schedule bakes in, without Claude Code's plugin cache: inside a session PATH holds
 * the `bin/` of each plugin's versioned cache dir, and an old one stays on disk after an update,
 * so a baked-in entry would keep running that old version. Every other entry stays, in order.
 */
export function pathForSchedule(path: string, env: { CLAUDE_CONFIG_DIR?: string | undefined }, platform: Platform): string {
  const sep = platform === "win32" ? ";" : ":";
  const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const config = env.CLAUDE_CONFIG_DIR ? `${norm(env.CLAUDE_CONFIG_DIR)}/plugins/cache` : undefined;
  const cached = (entry: string): boolean => {
    const e = norm(entry);
    if (e.includes("/.claude/plugins/cache/") || e.endsWith("/.claude/plugins/cache")) return true;
    return config !== undefined && (e === config || e.startsWith(`${config}/`));
  };
  return path
    .split(sep)
    .filter((e) => !cached(e))
    .join(sep);
}

export interface ScheduledCommand {
  command: string[];
  /** "starter": through the plugin's getty-bun starter; "bun": this Bun binary, pinned by path. */
  via: "starter" | "bun";
}

/**
 * What the schedule runs. The starter keeps working across a Bun bump or gc; the Bun path
 * of this run does not. The starter's contract is `<R>/bootstrap/getty-bun.* run <entry>`
 * with the entry relative to R, so R is the nearest directory above the script holding it.
 */
export function scheduledCommand(o: { platform: Platform; execPath: string; script: string; exists: (path: string) => boolean }): ScheduledCommand {
  const win = o.platform === "win32";
  // the target's path rules, not the host's: a win32 plan can be built and tested on Linux
  const p = win ? win32 : posix;
  const script = p.resolve(o.script);
  // dirname stops at the root, for UNC at \\server\share: nothing above a share is probed
  for (let dir = p.dirname(script); ; dir = p.dirname(dir)) {
    const file = p.join(dir, "bootstrap", win ? "getty-bun.ps1" : "getty-bun.sh");
    if (o.exists(file)) {
      const entry = p.relative(dir, script).split(p.sep).join("/");
      return {
        command: win
          ? ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file, "run", entry]
          : ["/bin/sh", file, "run", entry],
        via: "starter",
      };
    }
    if (p.dirname(dir) === dir) break;
  }
  return { command: [o.execPath, script], via: "bun" };
}
