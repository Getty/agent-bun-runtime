// The daily upgrade core: only CLI calls, a missing tool or a failed step fails the run.
import { describe, expect, test } from "bun:test";
import { formatReport, parsePluginList, pluginsToUpdate, runUpgrade, schedulePlan } from "../src/upgrade.js";
import type { Runner } from "../src/upgrade.js";

const listJson = (v: string): string =>
  JSON.stringify([
    { id: "ruler@getty", version: v, scope: "user", enabled: true },
    { id: "ruler@getty", version: v, scope: "project", enabled: true },
    { id: "old@getty", version: "1", scope: "user", enabled: false },
  ]);

function fake(opts: { missing?: string[]; fail?: string[]; versions?: Record<string, string> } = {}): { run: Runner; calls: string[] } {
  const calls: string[] = [];
  const state = { v: "1" };
  const run: Runner = async (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    if (opts.missing?.includes(cmd)) return { code: 127, out: `${cmd}: not found` };
    if (opts.fail?.includes(line)) return { code: 1, out: "boom\nlast words" };
    if (args[0] === "--version") return { code: 0, out: `${cmd} ${state.v}` };
    if (line === "claude plugin list --json") return { code: 0, out: listJson(state.v) };
    if (line.startsWith("claude plugin update")) state.v = "2";
    return { code: 0, out: "done" };
  };
  return { run, calls };
}

describe("runUpgrade", () => {
  test("runs claude update, marketplace, each user plugin once, skilletor sync", async () => {
    const f = fake();
    const r = await runUpgrade({ run: f.run });
    expect(r.ok).toBe(true);
    expect(f.calls).toContain("claude update");
    expect(f.calls).toContain("claude plugin marketplace update");
    expect(f.calls.filter((c) => c.startsWith("claude plugin update"))).toEqual(["claude plugin update ruler@getty --scope user"]);
    expect(f.calls).toContain("skilletor sync");
  });

  test("a missing skilletor fails the run with the fix in the message", async () => {
    const r = await runUpgrade({ run: fake({ missing: ["skilletor"] }).run });
    expect(r.ok).toBe(false);
    expect(r.steps.find((s) => s.name === "skilletor sync")?.detail).toContain("skilletor plugin");
  });

  test("a missing claude fails and the plugin step is reported skipped, not dropped", async () => {
    const r = await runUpgrade({ run: fake({ missing: ["claude"] }).run });
    expect(r.ok).toBe(false);
    expect(r.steps.map((s) => `${s.name}:${s.status}`)).toContain("plugins:skipped");
  });

  test("a failed step does not stop the later ones", async () => {
    const f = fake({ fail: ["claude update"] });
    const r = await runUpgrade({ run: f.run });
    expect(r.ok).toBe(false);
    expect(f.calls).toContain("skilletor sync");
    expect(r.steps[0]).toMatchObject({ name: "claude update", status: "failed", detail: "last words" });
  });

  test("--no-plugins skips the plugin calls but still syncs", async () => {
    const f = fake();
    const r = await runUpgrade({ run: f.run, noPlugins: true });
    expect(r.ok).toBe(true);
    expect(f.calls.some((c) => c.startsWith("claude plugin"))).toBe(false);
    expect(f.calls).toContain("skilletor sync");
  });

  test("an untrusted source is a warning, not a silent ok, and does not fail the run", async () => {
    const base = fake().run;
    const run: Runner = async (cmd, args) =>
      cmd === "skilletor" && args[0] === "sync"
        ? { code: 0, out: '  trust: source "karr" (git https://github.com/Getty/karr) - run: skilletor trust karr' }
        : base(cmd, args);
    const r = await runUpgrade({ run });
    expect(r.ok).toBe(true);
    const step = r.steps.find((s) => s.name === "skilletor sync");
    expect(step?.status).toBe("warn");
    expect(step?.detail).toContain("skilletor trust karr");
    expect(formatReport(r).endsWith("upgrade: ok with warnings")).toBe(true);
  });

  test("built-in plugins are not updated", () => {
    const list = parsePluginList(JSON.stringify([{ id: "cc-plugin-verbs@builtin", scope: "user", enabled: true }, { id: "ruler@getty", scope: "user", enabled: true }]));
    expect(pluginsToUpdate(list)).toEqual(["ruler@getty"]);
  });

  test("skilletor off PATH runs through the plugin's own starter, per platform", async () => {
    const calls: string[] = [];
    const run: Runner = async (cmd, args) => {
      calls.push([cmd, ...args].join(" "));
      if (cmd === "skilletor") return { code: 127, out: "not found" };
      if (args[0] === "--version") return { code: 0, out: "claude 1" };
      if (args.join(" ") === "plugin list --json") return { code: 0, out: JSON.stringify([{ id: "skilletor@getty", scope: "user", enabled: true, installPath: ["C:", "p", "skilletor", "1"].join(String.fromCharCode(92)) }]) };
      return { code: 0, out: "done" };
    };
    const win = await runUpgrade({ run, noPlugins: true, platform: "win32" });
    expect(win.ok).toBe(true);
    expect(calls.some((c) => c.startsWith("powershell.exe") && c.includes("C:/p/skilletor/1/bootstrap/getty-bun.ps1 run dist/skilletor.js sync"))).toBe(true);
    calls.length = 0;
    await runUpgrade({ run, noPlugins: true, platform: "linux" });
    expect(calls).toContain("sh C:/p/skilletor/1/bootstrap/getty-bun.sh run dist/skilletor.js sync");
  });

  test("the report names changed versions", async () => {
    const text = formatReport(await runUpgrade({ run: fake().run }));
    expect(text).toContain("changed ruler@getty: 1 -> 2");
    expect(text.endsWith("upgrade: ok")).toBe(true);
  });
});

describe("plugin list", () => {
  test("garbage gives an empty list, disabled and project entries are not updated", () => {
    expect(parsePluginList("not json")).toEqual([]);
    expect(pluginsToUpdate(parsePluginList(listJson("1")))).toEqual(["ruler@getty"]);
  });
});

describe("schedulePlan", () => {
  const command = ["C:/x/bun.exe", "C:/x/upgrade.js"];
  test("windows: one schtasks line, daily, with the time", () => {
    const p = schedulePlan({ platform: "win32", command, time: "03:30" });
    expect(p.commands[0].slice(0, 7)).toEqual(["schtasks", "/Create", "/F", "/SC", "DAILY", "/ST", "03:30"]);
    expect(p.remove[0]).toEqual(["schtasks", "/Delete", "/F", "/TN", "getty-bun-upgrade"]);
  });
  test("linux: a systemd user service and timer", () => {
    const p = schedulePlan({ platform: "linux", command: ["/opt/bun", "/x/my upgrade.js"] });
    expect(p.files.map((f) => f.path)).toEqual([".config/systemd/user/getty-bun-upgrade.service", ".config/systemd/user/getty-bun-upgrade.timer"]);
    expect(p.files[0].content).toContain("ExecStart=/opt/bun '/x/my upgrade.js'");
    expect(p.files[1].content).toContain("OnCalendar=*-*-* 04:00:00");
  });
  test("macos: a launchd agent with hour and minute", () => {
    const p = schedulePlan({ platform: "darwin", command, time: "05:07" });
    expect(p.files[0].content).toContain("<key>Hour</key><integer>5</integer>");
    expect(p.files[0].content).toContain("<key>Minute</key><integer>7</integer>");
  });
  test("a bad time is an error", () => {
    expect(() => schedulePlan({ platform: "linux", command, time: "25:00" })).toThrow(/HH:MM/);
  });
});
