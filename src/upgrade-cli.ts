// Entry for the daily upgrade: bundle it with `bun build` or run it with `getty-bun run`.
//   upgrade-cli.js [--no-plugins] [--schedule[=HH:MM]] [--remove]
// Exit 0 when every step passed, 1 when a step failed or a tool is missing, 2 on bad usage.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { formatReport, runUpgrade, schedulePlan } from "./upgrade.js";
import type { Platform, Runner } from "./upgrade.js";

export const bunRunner: Runner = async (cmd, args) => {
  const found = Bun.which(cmd);
  if (!found) return { code: 127, out: `${cmd}: not found on PATH` };
  // A .cmd shim (skilletor on Windows) only runs through cmd.exe.
  const argv = /\.(cmd|bat)$/i.test(found) ? ["cmd.exe", "/d", "/s", "/c", found, ...args] : [found, ...args];
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out + err };
};

export async function cli(argv: string[], run: Runner = bunRunner): Promise<number> {
  const known = (a: string): boolean => a === "--no-plugins" || a === "--remove" || a === "--schedule" || a.startsWith("--schedule=");
  const bad = argv.find((a) => !known(a));
  if (bad) {
    process.stderr.write(`upgrade: unknown argument ${bad}\nusage: [--no-plugins] [--schedule[=HH:MM]] [--remove]\n`);
    return 2;
  }
  const platform = process.platform as Platform;
  const sched = argv.find((a) => a === "--schedule" || a.startsWith("--schedule="));
  if (sched || argv.includes("--remove")) {
    const time = sched?.includes("=") ? sched.split("=")[1] : undefined;
    const self = [process.execPath, ...process.argv.slice(1, 2)];
    const plan = schedulePlan({ platform, command: self.concat(argv.includes("--no-plugins") ? ["--no-plugins"] : []), ...(time ? { time } : {}) });
    const todo = argv.includes("--remove") ? plan.remove : plan.commands;
    if (!argv.includes("--remove")) {
      for (const f of plan.files) {
        const path = join(homedir(), f.path);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, f.content);
      }
    }
    for (const c of todo) {
      const r = await run(c[0], c.slice(1));
      if (r.code !== 0) {
        process.stderr.write(`upgrade: ${c.join(" ")} failed: ${r.out.trim()}\n`);
        return 1;
      }
    }
    process.stdout.write(argv.includes("--remove") ? "upgrade: schedule removed\n" : "upgrade: schedule installed\n");
    return 0;
  }

  const report = await runUpgrade({ run, noPlugins: argv.includes("--no-plugins") });
  const text = `${new Date().toISOString()}\n${formatReport(report)}\n`;
  process.stdout.write(text);
  try {
    const log = join(process.env.GETTY_HOME ?? join(homedir(), ".getty"), "logs", "upgrade.log");
    mkdirSync(dirname(log), { recursive: true });
    appendFileSync(log, text);
  } catch {
    // the log is a convenience; the exit code and stdout carry the result
  }
  return report.ok ? 0 : 1;
}

if (import.meta.main) process.exit(await cli(process.argv.slice(2)));
