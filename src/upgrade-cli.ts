// Entry for the daily upgrade: bundle it with `bun build` or run it with `getty-bun run`.
//   upgrade-cli.js [--no-plugins] [--schedule[=HH:MM]] [--remove]
// Exit 0 when every step passed, 1 when a step failed or a tool is missing, 2 on bad usage.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { formatReport, isTime, pathForSchedule, runUpgrade, schedulePlan, scheduledCommand } from "./upgrade.js";
import type { Platform, Runner } from "./upgrade.js";

export const bunRunner: Runner = async (cmd, args) => {
  const found = Bun.which(cmd);
  if (!found) return { code: 127, out: `${cmd}: not found on PATH` };
  // A .cmd shim (skilletor on Windows) only runs through cmd.exe.
  const argv = /\.(cmd|bat)$/i.test(found) ? ["cmd.exe", "/d", "/s", "/c", found, ...args] : [found, ...args];
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out + err };
};

/** Appends, then keeps only the last `max` bytes, starting at a line: a daily log must not grow forever. */
export function appendCapped(path: string, text: string, max = 256 * 1024): void {
  appendFileSync(path, text);
  if (statSync(path).size <= max) return;
  const buf = readFileSync(path);
  let start = buf.length - max;
  if (buf[start - 1] !== 0x0a) {
    const nl = buf.indexOf(0x0a, start);
    start = nl < 0 ? buf.length : nl + 1;
  }
  writeFileSync(path, buf.subarray(start));
}

/** Everything the CLI takes from the process, injectable so tests never reach the real home. */
export interface CliOptions {
  platform?: string;
  home?: string;
  env?: Record<string, string | undefined>;
  execPath?: string;
  script?: string;
  now?: Date;
  exists?: (path: string) => boolean;
}

const lastLine = (s: string): string => s.trim().split(/\r?\n/).pop() ?? "";

export async function cli(argv: string[], run: Runner = bunRunner, opts: CliOptions = {}): Promise<number> {
  const known = (a: string): boolean => a === "--no-plugins" || a === "--remove" || a === "--schedule" || a.startsWith("--schedule=");
  const bad = argv.find((a) => !known(a));
  if (bad) {
    process.stderr.write(`upgrade: unknown argument ${bad}\nusage: [--no-plugins] [--schedule[=HH:MM]] [--remove]\n`);
    return 2;
  }
  const platform = (opts.platform ?? process.platform) as Platform;
  const home = opts.home ?? homedir();
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const sched = argv.find((a) => a === "--schedule" || a.startsWith("--schedule="));
  const remove = argv.includes("--remove");
  if (sched || remove) {
    const time = sched?.includes("=") ? sched.slice(sched.indexOf("=") + 1) : undefined;
    if (time !== undefined && !isTime(time)) {
      process.stderr.write(`upgrade: --schedule wants HH:MM, got ${time || "nothing"}\n`);
      return 2;
    }
    // removing needs no command, and a too long one must not block the removal
    const chosen = remove
      ? undefined
      : scheduledCommand({ platform, execPath: opts.execPath ?? process.execPath, script: opts.script ?? process.argv[1] ?? "", exists: opts.exists ?? existsSync });
    const command = chosen ? chosen.command.concat(argv.includes("--no-plugins") ? ["--no-plugins"] : []) : [];
    let plan: ReturnType<typeof schedulePlan>;
    try {
      plan = schedulePlan({ platform, command, home, ...(env.PATH !== undefined ? { path: pathForSchedule(env.PATH, env, platform) } : {}), ...(time ? { time } : {}) });
    } catch (e) {
      // the time is checked above, so what is left is the environment (a /TR too long)
      process.stderr.write(`upgrade: ${e instanceof Error ? e.message : String(e)}\n`);
      return 1;
    }
    if (chosen?.via === "bun") {
      process.stderr.write(`upgrade: no getty-bun starter above ${command[1]}; the schedule pins this Bun (${command[0]}), a Bun bump or gc leaves it behind\n`);
    }
    const runAll = async (cmds: string[][]): Promise<boolean> => {
      for (const c of cmds) {
        const r = await run(c[0], c.slice(1));
        if (r.code !== 0) {
          process.stderr.write(`upgrade: ${c.join(" ")} failed: ${r.out.trim()}\n`);
          return false;
        }
      }
      return true;
    };
    if (remove) {
      // the real file system, not opts.exists: that one stands in for the starter lookup
      const files = plan.files.map((f) => join(home, f.path));
      // without the files the unit is gone: systemctl would fail on a second --remove
      if (files.length > 0 && !files.some((f) => existsSync(f))) {
        process.stdout.write("upgrade: no schedule to remove\n");
        return 0;
      }
      // a failure keeps the files, so a retry finds the schedule again
      if (!(await runAll(plan.remove))) return 1;
      for (const f of files) rmSync(f, { force: true });
      if (!(await runAll(plan.removeAfter ?? []))) return 1;
      process.stdout.write("upgrade: schedule removed\n");
      return 0;
    }
    for (const f of plan.files) {
      const path = join(home, f.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, f.content);
    }
    for (const c of plan.reset ?? []) await run(c[0], c.slice(1));
    if (!(await runAll(plan.commands))) return 1;
    if (platform === "linux") await lingerHint(run, env);
    process.stdout.write("upgrade: schedule installed\n");
    return 0;
  }

  const report = await runUpgrade({ run, noPlugins: argv.includes("--no-plugins"), platform, now });
  const text = `${now.toISOString()}\n${formatReport(report)}\n`;
  process.stdout.write(text);
  try {
    const log = join(env.GETTY_HOME ?? join(home, ".getty"), "logs", "upgrade.log");
    mkdirSync(dirname(log), { recursive: true });
    appendCapped(log, text);
  } catch {
    // the log is a convenience; the exit code and stdout carry the result
  }
  return report.ok ? 0 : 1;
}

// A user timer runs only while its user has a session, unless linger is on. Enabling it is the user's call.
async function lingerHint(run: Runner, env: Record<string, string | undefined>): Promise<void> {
  let user = env.USER;
  try {
    user ||= userInfo().username;
  } catch {
    // no passwd entry: reported below as not checkable
  }
  const r = user ? await run("loginctl", ["show-user", user, "-p", "Linger"]) : { code: 1, out: "no user name" };
  if (r.code === 0 && /^Linger=yes$/m.test(r.out)) return;
  if (r.code === 0 && /^Linger=no$/m.test(r.out)) {
    process.stderr.write(`upgrade: the timer runs only while ${user} has a session; to run it without one: loginctl enable-linger ${user}\n`);
    return;
  }
  process.stderr.write(`upgrade: could not check linger for ${user ?? "this user"}: ${lastLine(r.out) || `exit ${r.code}`}\n`);
}

if (import.meta.main) process.exit(await cli(process.argv.slice(2)));
