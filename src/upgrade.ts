// The daily upgrade: Claude Code, its plugins and skilletor, through their own CLIs.
// One core for every OS; only the schedule (schedulePlan) differs per platform.
// Nothing here is skipped silently: a missing tool or a failed step makes the run fail.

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

/** The plugins worth updating: enabled ones, user scope, each id once; built-in ones have no marketplace. */
export function pluginsToUpdate(list: PluginEntry[]): string[] {
  const ids = list
    .filter((e) => e.enabled !== false && (e.scope ?? "user") === "user" && !e.id.endsWith("@builtin"))
    .map((e) => e.id);
  return [...new Set(ids)];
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
      for (const e of entries) versionsBefore[e.id] = e.version ?? "unknown";
      for (const id of pluginsToUpdate(entries)) {
        const r = await run("claude", ["plugin", "update", id, "--scope", "user"]);
        add(`plugin update ${id}`, r.code === 0 ? "ok" : "failed", lastLine(r.out));
      }
      const after = await run("claude", ["plugin", "list", "--json"]);
      for (const e of parsePluginList(after.out)) versionsAfter[e.id] = e.version ?? "unknown";
    }
    versionsAfter.claude = await versionOf(run, "claude");
  }

  // Outside a Claude session the plugin's bin/ is not on PATH: fall back to the plugin's own starter.
  let sync: [string, string[]] | null = haveSkilletor ? ["skilletor", ["sync"]] : null;
  if (!sync && haveClaude) {
    const listed = await run("claude", ["plugin", "list", "--json"]);
    const sk = parsePluginList(listed.out).find((e) => e.id.startsWith("skilletor@") && e.installPath);
    if (sk?.installPath) {
      const root = sk.installPath.replace(/\\/g, "/");
      sync =
        (opts.platform ?? process.platform) === "win32"
          ? ["powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", `${root}/bootstrap/getty-bun.ps1`, "run", "dist/skilletor.js", "sync"]]
          : ["sh", [`${root}/bootstrap/getty-bun.sh`, "run", "dist/skilletor.js", "sync"]];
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
  /** Commands that activate the schedule, in order. */
  commands: string[][];
  /** Commands that remove it again. */
  remove: string[][];
}

export interface ScheduleOptions {
  platform: Platform;
  /** The command line the schedule runs, as one argv. */
  command: string[];
  /** HH:MM local time. */
  time?: string;
  name?: string;
}

const NAME = "getty-bun-upgrade";

function quoteWin(a: string): string {
  return /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
}

function quoteSh(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

export function schedulePlan(o: ScheduleOptions): SchedulePlan {
  const time = o.time ?? "04:00";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(`time must be HH:MM, got ${time}`);
  const name = o.name ?? NAME;
  if (o.platform === "win32") {
    const tr = o.command.map(quoteWin).join(" ");
    return {
      files: [],
      commands: [["schtasks", "/Create", "/F", "/SC", "DAILY", "/ST", time, "/TN", name, "/TR", tr]],
      remove: [["schtasks", "/Delete", "/F", "/TN", name]],
    };
  }
  if (o.platform === "darwin") {
    const label = `com.getty.${name}`;
    const [h, m] = time.split(":").map(Number);
    const args = o.command.map((a) => `    <string>${a.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</string>`).join("\n");
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>${m}</integer></dict>
</dict>
</plist>
`;
    const path = `Library/LaunchAgents/${label}.plist`;
    return {
      files: [{ path, content: plist }],
      commands: [["launchctl", "load", "-w", `~/${path}`]],
      remove: [["launchctl", "unload", "-w", `~/${path}`]],
    };
  }
  const exec = o.command.map(quoteSh).join(" ");
  const service = `[Unit]
Description=getty-bun daily upgrade

[Service]
Type=oneshot
ExecStart=${exec}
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
    commands: [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", `${name}.timer`]],
    remove: [["systemctl", "--user", "disable", "--now", `${name}.timer`]],
  };
}
