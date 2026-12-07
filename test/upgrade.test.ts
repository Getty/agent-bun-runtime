// The daily upgrade core: only CLI calls, a missing tool or a failed step fails the run.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { appendCapped, cli } from "../src/upgrade-cli.js";
import type { CliOptions } from "../src/upgrade-cli.js";
import { authStatus, formatReport, isBuiltin, isTime, parsePluginList, pathForSchedule, pluginsToUpdate, runUpgrade, schedulePlan, scheduledCommand } from "../src/upgrade.js";
import type { Runner } from "../src/upgrade.js";

// Every temp dir of this file; removed in afterEach, never the real home.
const temps: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "abr-upgrade-test-"));
  temps.push(d);
  return d;
};
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

// Real shapes of `claude auth status --json` (Claude Code 2.1.337).
const LOGGED_IN = '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","loginExpiresAt":"2030-01-15T12:00:00.000Z","email":"someone@example.com","orgName":"Example Org"}';
const LOGGED_OUT = '{"loggedIn":false,"authMethod":"none","loginExpiresAt":null}';
const FAR = '{"loggedIn":true,"authMethod":"claude.ai","loginExpiresAt":"2099-01-01T00:00:00.000Z"}';
const NOW = new Date("2026-12-01T00:00:00Z");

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
    if (line === "claude auth status --json") return { code: 0, out: FAR };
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
    expect(f.calls).toContain("skilletor sync --scope user");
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
    expect(f.calls).toContain("skilletor sync --scope user");
    expect(r.steps.find((x) => x.name === "claude update")).toMatchObject({ status: "failed", detail: "last words" });
  });

  test("--no-plugins skips the plugin calls but still syncs", async () => {
    const f = fake();
    const r = await runUpgrade({ run: f.run, noPlugins: true });
    expect(r.ok).toBe(true);
    expect(f.calls.some((c) => c.startsWith("claude plugin"))).toBe(false);
    expect(f.calls).toContain("skilletor sync --scope user");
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
    expect(calls.some((c) => c.startsWith("powershell.exe") && c.includes("C:/p/skilletor/1/bootstrap/getty-bun.ps1 run dist/skilletor.js sync --scope user"))).toBe(true);
    calls.length = 0;
    await runUpgrade({ run, noPlugins: true, platform: "linux" });
    expect(calls).toContain("sh C:/p/skilletor/1/bootstrap/getty-bun.sh run dist/skilletor.js sync --scope user");
  });

  test("the report names changed versions", async () => {
    const text = formatReport(await runUpgrade({ run: fake().run, now: NOW }));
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
    expect(p.files[0].content).toContain("ExecStart=/opt/bun \"/x/my upgrade.js\"");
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

describe("claude auth step", () => {
  test("logged in with a distant expiry is ok and names the day", () => {
    expect(authStatus(LOGGED_IN, NOW)).toEqual({ status: "ok", detail: "logged in until 2030-01-15" });
  });
  test("an expiry within days warns with the day and the login command", () => {
    const r = authStatus(LOGGED_IN, new Date("2030-01-12T12:00:00Z"));
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("login expires 2030-01-15");
    expect(r.detail).toContain("claude auth login");
  });
  test("an expiry in the past warns login expired", () => {
    const r = authStatus(LOGGED_IN, new Date("2030-01-16T00:00:00Z"));
    expect(r.status).toBe("warn");
    expect(r.detail).toContain("login expired 2030-01-15");
  });
  test("logged out returned with exit 1 is a warning and the run stays ok", async () => {
    const base = fake().run;
    const run: Runner = async (cmd, args) => (args.join(" ") === "auth status --json" ? { code: 1, out: LOGGED_OUT } : base(cmd, args));
    const r = await runUpgrade({ run, now: NOW });
    expect(r.steps.find((x) => x.name === "claude auth")).toMatchObject({ status: "warn" });
    expect(r.steps.find((x) => x.name === "claude auth")?.detail).toContain("not logged in");
    expect(r.ok).toBe(true);
  });
  test("an api key login without expiry is ok", () => {
    const r = authStatus('{"loggedIn":true,"authMethod":"api_key","loginExpiresAt":null}', NOW);
    expect(r.status).toBe("ok");
    expect(r.detail).toContain("no expiry");
  });
  test("unreadable forms warn and never fail the run", async () => {
    for (const out of ["Logged in as someone", "{}", "{not json}", "claude: not found"]) {
      const r = authStatus(out, NOW);
      expect(r.status).toBe("warn");
      expect(r.detail).toContain("could not read claude auth status");
    }
    const base = fake().run;
    const run: Runner = async (cmd, args) => (args.join(" ") === "auth status --json" ? { code: 127, out: "claude: not found" } : base(cmd, args));
    const r = await runUpgrade({ run, now: NOW });
    expect(r.steps.find((x) => x.name === "claude auth")?.status).toBe("warn");
    expect(r.ok).toBe(true);
  });
  test("the detail never carries the email or the organization", () => {
    for (const now of [NOW, new Date("2030-01-12T12:00:00Z"), new Date("2030-01-16T00:00:00Z")]) {
      const d = authStatus(LOGGED_IN, now).detail;
      expect(d).not.toContain("someone@example.com");
      expect(d).not.toContain("Example Org");
    }
    expect(authStatus(`{"email":"someone@example.com","orgName":"Example Org"}`, NOW).detail).not.toContain("someone@example.com");
  });
  test("stderr noise before the JSON is tolerated", () => {
    expect(authStatus(`warning: something odd\n${LOGGED_IN}\n`, NOW)).toEqual({ status: "ok", detail: "logged in until 2030-01-15" });
  });
  test("it runs before claude update", async () => {
    const f = fake();
    await runUpgrade({ run: f.run, now: NOW });
    expect(f.calls.indexOf("claude auth status --json")).toBeGreaterThanOrEqual(0);
    expect(f.calls.indexOf("claude auth status --json")).toBeLessThan(f.calls.indexOf("claude update"));
  });
});

describe("schedulePlan quoting and environment", () => {
  test("linux: PATH goes into Environment= with % doubled and the value quoted", () => {
    const p = schedulePlan({ platform: "linux", command: ["/opt/bun", "/x/u.js"], path: "/opt/my tools/100%:/usr/bin" });
    expect(p.files[0].content).toContain('Environment="PATH=/opt/my tools/100%%:/usr/bin"\n');
  });
  test("linux: no path, no Environment line", () => {
    const p = schedulePlan({ platform: "linux", command: ["/opt/bun", "/x/u.js"] });
    expect(p.files[0].content).not.toContain("Environment=");
  });
  test("linux: ExecStart doubles $ and %, escapes quote and backslash", () => {
    const p = schedulePlan({ platform: "linux", command: ["/opt/bun", "a$b", "50%", 'q"x', "b\\s"] });
    expect(p.files[0].content).toContain('ExecStart=/opt/bun "a$$b" "50%%" "q\\"x" "b\\\\s"\n');
  });
  test("linux: the program path gets %% but not $$, arguments get both", () => {
    const p = schedulePlan({ platform: "linux", command: ["/opt/100%/b$n", "a$b", "5%"] });
    expect(p.files[0].content).toContain('ExecStart="/opt/100%%/b$n" "a$$b" "5%%"\n');
  });
  test("macos: PATH lands in EnvironmentVariables, XML-escaped", () => {
    const p = schedulePlan({ platform: "darwin", command: ["/opt/bun", "/x/u.js"], home: "/Users/t", path: "/a&b:<c>:/d" });
    expect(p.files[0].content).toContain("<key>EnvironmentVariables</key><dict><key>PATH</key><string>/a&amp;b:&lt;c&gt;:/d</string></dict>");
  });
  test("macos: commands use the absolute plist path, reset unloads it, remove is unload -w", () => {
    const p = schedulePlan({ platform: "darwin", command: ["/opt/bun", "/x/u.js"], home: "/Users/t" });
    const abs = "/Users/t/Library/LaunchAgents/com.getty.getty-bun-upgrade.plist";
    expect(p.reset).toEqual([["launchctl", "unload", abs]]);
    expect(p.commands).toEqual([["launchctl", "load", "-w", abs]]);
    expect(p.remove).toEqual([["launchctl", "unload", "-w", abs]]);
    expect(JSON.stringify(p)).not.toContain("~");
  });
  test("windows: a /TR over 261 characters throws, exactly 261 does not", () => {
    expect(() => schedulePlan({ platform: "win32", command: ["a".repeat(262)] })).toThrow("261");
    const p = schedulePlan({ platform: "win32", command: ["a".repeat(261)] });
    expect(p.commands[0].at(-1)?.length).toBe(261);
  });
});

describe("built-in plugins", () => {
  test("isBuiltin is true for @builtin ids only", () => {
    expect(isBuiltin("cc-plugin-verbs@builtin")).toBe(true);
    expect(isBuiltin("ruler@getty")).toBe(false);
    expect(isBuiltin("builtin@getty")).toBe(false);
  });
  test("a built-in without a version, before or after, is not in the versions nor the report", async () => {
    const base = fake().run;
    let listed = 0;
    const run: Runner = async (cmd, args) => {
      if (args.join(" ") === "plugin list --json") {
        listed++;
        const list = JSON.parse(listJson("1")) as object[];
        list.push({ id: "verbs@builtin", scope: "user", enabled: true });
        // appears only in the after-list as well
        if (listed > 1) list.push({ id: "late@builtin", scope: "user", enabled: true });
        return { code: 0, out: JSON.stringify(list) };
      }
      return base(cmd, args);
    };
    const r = await runUpgrade({ run, now: NOW });
    expect(Object.keys(r.versionsBefore).some((k) => k.endsWith("@builtin"))).toBe(false);
    expect(Object.keys(r.versionsAfter).some((k) => k.endsWith("@builtin"))).toBe(false);
    expect(formatReport(r)).not.toContain("@builtin");
    // the other plugins still report
    expect(r.versionsBefore["ruler@getty"]).toBeDefined();
  });
});

describe("pathForSchedule", () => {
  const none = {};
  test("drops the default .claude plugin cache entries and keeps the others in order", () => {
    const path = "/opt/bin:/home/someone/.claude/plugins/cache/mk/plug/abc123/bin:/usr/bin:/home/someone/.claude/plugins/cache/mk/plug/def456/bin:/bin";
    expect(pathForSchedule(path, none, "linux")).toBe("/opt/bin:/usr/bin:/bin");
  });
  test("an entry that is the cache directory itself is dropped, with or without a trailing slash", () => {
    expect(pathForSchedule("/a:/home/someone/.claude/plugins/cache:/b", none, "linux")).toBe("/a:/b");
    expect(pathForSchedule("/a:/home/someone/.claude/plugins/cache/:/b", none, "linux")).toBe("/a:/b");
  });
  test("a lookalike (.claude/plugins/cachex) is kept", () => {
    expect(pathForSchedule("/a:/home/someone/.claude/plugins/cachex/bin:/b", none, "linux")).toBe("/a:/home/someone/.claude/plugins/cachex/bin:/b");
  });
  test("other .claude plugin directories are kept", () => {
    expect(pathForSchedule("/home/someone/.claude/plugins/data/x/bin:/a", none, "linux")).toBe("/home/someone/.claude/plugins/data/x/bin:/a");
  });
  test("CLAUDE_CONFIG_DIR not named .claude: its cache and below are dropped, with or without a trailing slash", () => {
    const path = "/a:/srv/cfg/plugins/cache/mk/p/h/bin:/srv/cfg/plugins/cache:/b";
    expect(pathForSchedule(path, { CLAUDE_CONFIG_DIR: "/srv/cfg" }, "linux")).toBe("/a:/b");
    expect(pathForSchedule(path, { CLAUDE_CONFIG_DIR: "/srv/cfg/" }, "linux")).toBe("/a:/b");
  });
  test("without CLAUDE_CONFIG_DIR a custom cache is kept; an empty one adds no rule", () => {
    const path = "/a:/srv/cfg/plugins/cache/mk/p/h/bin:/b";
    expect(pathForSchedule(path, none, "linux")).toBe(path);
    expect(pathForSchedule(path, { CLAUDE_CONFIG_DIR: "" }, "linux")).toBe(path);
    expect(pathForSchedule(path, { CLAUDE_CONFIG_DIR: undefined }, "linux")).toBe(path);
  });
  test("a sibling of the configured cache (plugins/cachex) is kept", () => {
    expect(pathForSchedule("/srv/cfg/plugins/cachex/bin:/a", { CLAUDE_CONFIG_DIR: "/srv/cfg" }, "linux")).toBe("/srv/cfg/plugins/cachex/bin:/a");
  });
  test("win32: ';' separates, backslashes count as slashes, the rest keeps its spelling", () => {
    const bs = String.fromCharCode(92);
    const w = (...parts: string[]): string => parts.join(bs);
    const keep1 = w("C:", "Windows", "System32");
    const keep2 = w("C:", "Users", "someone", "bin");
    const cache = w("C:", "Users", "someone", ".claude", "plugins", "cache", "mk", "p", "h", "bin");
    const cfgCache = w("D:", "cfg", "plugins", "cache", "mk", "p", "h") + bs;
    const path = [keep1, cache, keep2, cfgCache].join(";");
    expect(pathForSchedule(path, {}, "win32")).toBe([keep1, keep2, cfgCache].join(";"));
    expect(pathForSchedule(path, { CLAUDE_CONFIG_DIR: "D:" + bs + "cfg" + bs }, "win32")).toBe([keep1, keep2].join(";"));
  });
  test("win32 does not split on ':' (a drive letter), linux does not split on ';'", () => {
    expect(pathForSchedule("C:/a;C:/b", {}, "win32")).toBe("C:/a;C:/b");
    // one linux entry "/a;/home/…/cache/x" (it holds the cache path), so it goes as a whole
    expect(pathForSchedule("/a;/home/someone/.claude/plugins/cache/x:/b", {}, "linux")).toBe("/b");
    expect(pathForSchedule("/a;/b:/c", {}, "linux")).toBe("/a;/b:/c");
  });
});

describe("package exports", () => {
  test("./upgrade and ./upgrade-cli are exported with types and default", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { exports: Record<string, unknown> };
    expect(pkg.exports["./upgrade"]).toEqual({ types: "./dist/upgrade.d.ts", default: "./dist/upgrade.js" });
    expect(pkg.exports["./upgrade-cli"]).toEqual({ types: "./dist/upgrade-cli.d.ts", default: "./dist/upgrade-cli.js" });
  });
});

describe("schedulePlan removeAfter", () => {
  test("linux: daemon-reload after the files are gone; darwin and windows: nothing", () => {
    expect(schedulePlan({ platform: "linux", command: ["/opt/bun", "/x/u.js"] }).removeAfter).toEqual([["systemctl", "--user", "daemon-reload"]]);
    expect(schedulePlan({ platform: "darwin", command: ["/opt/bun", "/x/u.js"], home: "/Users/t" }).removeAfter).toEqual([]);
    expect(schedulePlan({ platform: "win32", command: ["C:/x/bun.exe"] }).removeAfter).toEqual([]);
  });
});

describe("isTime", () => {
  test("accepts HH:MM only", () => {
    for (const t of ["00:00", "04:00", "23:59"]) expect(isTime(t)).toBe(true);
    for (const t of ["", "24:00", "25:00", "4:00", "04:60", "04:00:00"]) expect(isTime(t)).toBe(false);
  });
});

describe("scheduledCommand", () => {
  test("posix: the nearest starter above the script, entry relative to it", () => {
    const r = scheduledCommand({ platform: "linux", execPath: "/opt/bun", script: "/x/plug/dist/upgrade.js", exists: (p) => p === "/x/plug/bootstrap/getty-bun.sh" });
    expect(r).toEqual({ command: ["/bin/sh", "/x/plug/bootstrap/getty-bun.sh", "run", "dist/upgrade.js"], via: "starter" });
  });
  test("windows: a backslash script path runs through powershell and the ps1 starter", () => {
    const r = scheduledCommand({ platform: "win32", execPath: "C:\\b\\bun.exe", script: "C:\\x\\plug\\dist\\upgrade.js", exists: (p) => p === "C:\\x\\plug\\bootstrap\\getty-bun.ps1" });
    expect(r.via).toBe("starter");
    expect(r.command).toEqual(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "C:\\x\\plug\\bootstrap\\getty-bun.ps1", "run", "dist/upgrade.js"]);
  });
  test("windows: the /TR of a starter path with a space is quoted exactly", () => {
    const r = scheduledCommand({ platform: "win32", execPath: "C:\\b\\bun.exe", script: "C:\\Users\\A B\\p\\dist\\upgrade.js", exists: (p) => p === "C:\\Users\\A B\\p\\bootstrap\\getty-bun.ps1" });
    const p = schedulePlan({ platform: "win32", command: r.command });
    expect(p.commands[0].at(-1)).toBe('powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\\Users\\A B\\p\\bootstrap\\getty-bun.ps1" run dist/upgrade.js');
  });
  test("windows UNC: nothing above the share is probed", () => {
    const seen: string[] = [];
    const r = scheduledCommand({ platform: "win32", execPath: "C:\\b\\bun.exe", script: "\\\\srv\\share\\a\\b\\upgrade.js", exists: (p) => (seen.push(p), false) });
    expect(r.via).toBe("bun");
    expect(seen.length).toBeGreaterThan(0);
    for (const f of seen) expect(f.startsWith("\\\\srv\\share\\")).toBe(true);
    expect(seen.at(-1)).toBe("\\\\srv\\share\\bootstrap\\getty-bun.ps1");
  });
  test("posix: a relative script is resolved before the search", () => {
    const seen: string[] = [];
    const r = scheduledCommand({ platform: "linux", execPath: "/opt/bun", script: "dist/upgrade.js", exists: (p) => (seen.push(p), false) });
    expect(seen.every((f) => f.startsWith("/"))).toBe(true);
    expect(r.command[1]).toBe(posix.resolve("dist/upgrade.js"));
  });
  test("no starter found falls back to this Bun and the script", () => {
    const r = scheduledCommand({ platform: "linux", execPath: "/opt/bun", script: "/x/plug/dist/upgrade.js", exists: () => false });
    expect(r).toEqual({ command: ["/opt/bun", "/x/plug/dist/upgrade.js"], via: "bun" });
  });
});

describe("appendCapped", () => {
  const line = (n: number): string => `line${String(n).padStart(5, "0")}\n`; // 10 bytes
  test("under max it only appends", () => {
    const f = join(tmp(), "log");
    appendCapped(f, line(1), 100);
    appendCapped(f, line(2), 100);
    expect(readFileSync(f, "utf8")).toBe(line(1) + line(2));
  });
  test("over max it keeps at most max bytes, from a line start, the newest text", () => {
    const f = join(tmp(), "log");
    writeFileSync(f, [1, 2, 3, 4, 5, 6, 7, 8, 9].map(line).join(""));
    appendCapped(f, line(10), 45);
    const got = readFileSync(f, "utf8");
    expect(got.length).toBeLessThanOrEqual(45);
    expect(got.startsWith("line")).toBe(true);
    expect(got).toBe([7, 8, 9, 10].map(line).join(""));
  });
});

describe("cli", () => {
  function setup(): { home: string; opts: CliOptions } {
    const home = tmp();
    return {
      home,
      opts: {
        platform: "linux",
        home,
        env: { GETTY_HOME: join(home, "gh"), USER: "tester", PATH: "/opt/bin:/usr/bin" },
        execPath: "/opt/bun",
        script: "/x/plug/dist/upgrade.js",
        now: NOW,
        exists: (p) => p === "/x/plug/bootstrap/getty-bun.sh",
      },
    };
  }
  /** A runner that records calls; `answers` maps a full command line to its result. */
  function runner(answers: Record<string, { code: number; out: string }> = {}): { run: Runner; calls: string[] } {
    const calls: string[] = [];
    const run: Runner = async (cmd, args) => {
      const line = [cmd, ...args].join(" ");
      calls.push(line);
      return answers[line] ?? { code: 0, out: "" };
    };
    return { run, calls };
  }
  async function capture(fn: () => Promise<number>): Promise<{ code: number; err: string; out: string }> {
    const ow = process.stdout.write;
    const ew = process.stderr.write;
    let out = "";
    let err = "";
    process.stdout.write = ((s: string | Uint8Array) => ((out += String(s)), true)) as typeof process.stdout.write;
    process.stderr.write = ((s: string | Uint8Array) => ((err += String(s)), true)) as typeof process.stderr.write;
    try {
      return { code: await fn(), err, out };
    } finally {
      process.stdout.write = ow;
      process.stderr.write = ew;
    }
  }
  const linger = (u: string): string => `loginctl show-user ${u} -p Linger`;

  test("linux --schedule writes both units under the given home with PATH and the starter", async () => {
    const { home, opts } = setup();
    const r = runner({ [linger("tester")]: { code: 0, out: "Linger=yes\n" } });
    const c = await capture(() => cli(["--schedule"], r.run, opts));
    expect(c.code).toBe(0);
    const dir = join(home, ".config/systemd/user");
    const svc = readFileSync(join(dir, "getty-bun-upgrade.service"), "utf8");
    expect(existsSync(join(dir, "getty-bun-upgrade.timer"))).toBe(true);
    expect(svc).toContain('Environment="PATH=/opt/bin:/usr/bin"');
    expect(svc).toContain("ExecStart=/bin/sh /x/plug/bootstrap/getty-bun.sh run dist/upgrade.js");
    expect(c.err).not.toContain("pins this Bun");
  });
  test("linux --schedule runs daemon-reload then enable --now, never enable-linger", async () => {
    const { opts } = setup();
    const r = runner({ [linger("tester")]: { code: 0, out: "Linger=no\n" } });
    await capture(() => cli(["--schedule"], r.run, opts));
    expect(r.calls.slice(0, 2)).toEqual(["systemctl --user daemon-reload", "systemctl --user enable --now getty-bun-upgrade.timer"]);
    expect(r.calls.some((x) => x.includes("enable-linger"))).toBe(false);
  });
  test("Linger=no prints one hint line with the enable-linger command and exits 0", async () => {
    const { opts } = setup();
    const r = runner({ [linger("tester")]: { code: 0, out: "Linger=no\n" } });
    const c = await capture(() => cli(["--schedule"], r.run, opts));
    expect(c.code).toBe(0);
    const lines = c.err.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("loginctl enable-linger tester");
  });
  test("Linger=yes prints no linger line", async () => {
    const { opts } = setup();
    const r = runner({ [linger("tester")]: { code: 0, out: "Linger=yes\n" } });
    const c = await capture(() => cli(["--schedule"], r.run, opts));
    expect(c.code).toBe(0);
    expect(c.err).not.toContain("linger");
  });
  test("a failing loginctl prints could not check linger and still exits 0", async () => {
    const { opts } = setup();
    const r = runner({ [linger("tester")]: { code: 1, out: "Failed to connect to bus" } });
    const c = await capture(() => cli(["--schedule"], r.run, opts));
    expect(c.code).toBe(0);
    expect(c.err).toContain("could not check linger");
  });
  const unitDir = (home: string): string => join(home, ".config/systemd/user");
  const SVC = "getty-bun-upgrade.service";
  const TMR = "getty-bun-upgrade.timer";
  const installLinux = async (opts: CliOptions): Promise<void> => {
    await capture(() => cli(["--schedule"], runner().run, opts));
  };
  test("linux --schedule then --remove: disable, files deleted, daemon-reload, in that order; no loginctl", async () => {
    const { home, opts } = setup();
    await installLinux(opts);
    expect(existsSync(join(unitDir(home), SVC))).toBe(true);
    const r = runner();
    const seenAtReload: boolean[] = [];
    const run: Runner = async (cmd, args) => {
      if (args.join(" ") === "--user daemon-reload") seenAtReload.push(existsSync(join(unitDir(home), SVC)) || existsSync(join(unitDir(home), TMR)));
      return r.run(cmd, args);
    };
    const c = await capture(() => cli(["--remove"], run, opts));
    expect(c.code).toBe(0);
    expect(c.out).toBe("upgrade: schedule removed\n");
    expect(r.calls).toEqual(["systemctl --user disable --now getty-bun-upgrade.timer", "systemctl --user daemon-reload"]);
    expect(seenAtReload).toEqual([false]);
    expect(existsSync(join(unitDir(home), SVC))).toBe(false);
    expect(existsSync(join(unitDir(home), TMR))).toBe(false);
  });
  test("linux --remove with a failing disable exits 1, keeps the files, runs no daemon-reload", async () => {
    const { home, opts } = setup();
    await installLinux(opts);
    const r = runner({ "systemctl --user disable --now getty-bun-upgrade.timer": { code: 1, out: "boom" } });
    const c = await capture(() => cli(["--remove"], r.run, opts));
    expect(c.code).toBe(1);
    expect(c.err).toContain("upgrade:");
    expect(existsSync(join(unitDir(home), SVC))).toBe(true);
    expect(existsSync(join(unitDir(home), TMR))).toBe(true);
    expect(r.calls).toEqual(["systemctl --user disable --now getty-bun-upgrade.timer"]);
    expect(c.out).not.toContain("schedule removed");
  });
  test("linux --remove with a failing daemon-reload exits 1 after the files are gone", async () => {
    const { home, opts } = setup();
    await installLinux(opts);
    const r = runner({ "systemctl --user daemon-reload": { code: 1, out: "no bus" } });
    const c = await capture(() => cli(["--remove"], r.run, opts));
    expect(c.code).toBe(1);
    expect(existsSync(join(unitDir(home), SVC))).toBe(false);
    expect(c.out).not.toContain("schedule removed");
  });
  test("linux --remove with nothing installed says so, calls nothing, exits 0", async () => {
    const { home, opts } = setup();
    const r = runner();
    const c = await capture(() => cli(["--remove"], r.run, opts));
    expect(c.code).toBe(0);
    expect(c.out).toBe("upgrade: no schedule to remove\n");
    expect(r.calls).toEqual([]);
    expect(existsSync(join(home, ".config"))).toBe(false);
  });
  test("linux --remove with only the timer present still removes it", async () => {
    const { home, opts } = setup();
    await installLinux(opts);
    rmSync(join(unitDir(home), SVC));
    const r = runner();
    const c = await capture(() => cli(["--remove"], r.run, opts));
    expect(c.code).toBe(0);
    expect(r.calls).toEqual(["systemctl --user disable --now getty-bun-upgrade.timer", "systemctl --user daemon-reload"]);
    expect(existsSync(join(unitDir(home), TMR))).toBe(false);
  });
  test("darwin --remove: unload -w, then the plist is gone; nothing after", async () => {
    const { home, opts } = setup();
    const abs = `${home}/Library/LaunchAgents/com.getty.getty-bun-upgrade.plist`;
    await capture(() => cli(["--schedule"], runner().run, { ...opts, platform: "darwin" }));
    expect(existsSync(abs)).toBe(true);
    const r = runner();
    const c = await capture(() => cli(["--remove"], r.run, { ...opts, platform: "darwin" }));
    expect(c.code).toBe(0);
    expect(c.out).toBe("upgrade: schedule removed\n");
    expect(r.calls).toEqual([`launchctl unload -w ${abs}`]);
    expect(existsSync(abs)).toBe(false);
  });
  test("darwin --remove with a failing unload exits 1 and keeps the plist", async () => {
    const { home, opts } = setup();
    const abs = `${home}/Library/LaunchAgents/com.getty.getty-bun-upgrade.plist`;
    await capture(() => cli(["--schedule"], runner().run, { ...opts, platform: "darwin" }));
    const r = runner({ [`launchctl unload -w ${abs}`]: { code: 1, out: "boom" } });
    const c = await capture(() => cli(["--remove"], r.run, { ...opts, platform: "darwin" }));
    expect(c.code).toBe(1);
    expect(existsSync(abs)).toBe(true);
  });
  test("darwin --remove with nothing installed says so and calls nothing", async () => {
    const { opts } = setup();
    const r = runner();
    const c = await capture(() => cli(["--remove"], r.run, { ...opts, platform: "darwin" }));
    expect(c.code).toBe(0);
    expect(c.out).toBe("upgrade: no schedule to remove\n");
    expect(r.calls).toEqual([]);
  });
  test("win32 --remove has no files and still runs schtasks /Delete", async () => {
    const { home, opts } = setup();
    const r = runner();
    const c = await capture(() => cli(["--remove"], r.run, { ...opts, platform: "win32" }));
    expect(c.code).toBe(0);
    expect(c.out).toBe("upgrade: schedule removed\n");
    expect(r.calls).toEqual(["schtasks /Delete /F /TN getty-bun-upgrade"]);
    expect(existsSync(join(home, ".config"))).toBe(false);
  });
  const CACHE_PATH = "/opt/bin:/home/someone/.claude/plugins/cache/mk/skilletor/old111/bin:/usr/bin:/home/someone/.claude/plugins/cache/mk/skilletor/new222/bin";
  test("linux --schedule bakes PATH without the plugin cache entries into the unit", async () => {
    const { home, opts } = setup();
    await capture(() => cli(["--schedule"], runner().run, { ...opts, env: { ...opts.env, PATH: CACHE_PATH } }));
    const svc = readFileSync(join(unitDir(home), SVC), "utf8");
    expect(svc).toContain('Environment="PATH=/opt/bin:/usr/bin"');
    expect(svc).not.toContain("plugins/cache");
  });
  test("linux --schedule drops the CLAUDE_CONFIG_DIR cache too", async () => {
    const { home, opts } = setup();
    const path = "/opt/bin:/srv/cfg/plugins/cache/mk/p/h/bin:/usr/bin";
    await capture(() => cli(["--schedule"], runner().run, { ...opts, env: { ...opts.env, PATH: path, CLAUDE_CONFIG_DIR: "/srv/cfg" } }));
    expect(readFileSync(join(unitDir(home), SVC), "utf8")).toContain('Environment="PATH=/opt/bin:/usr/bin"');
  });
  test("darwin --schedule bakes PATH without the plugin cache entries into the plist", async () => {
    const { home, opts } = setup();
    await capture(() => cli(["--schedule"], runner().run, { ...opts, platform: "darwin", env: { ...opts.env, PATH: CACHE_PATH } }));
    const plist = readFileSync(`${home}/Library/LaunchAgents/com.getty.getty-bun-upgrade.plist`, "utf8");
    expect(plist).toContain("<key>PATH</key><string>/opt/bin:/usr/bin</string>");
    expect(plist).not.toContain("plugins/cache");
  });
  test("an empty --schedule= exits 2 and runs nothing", async () => {
    const { opts } = setup();
    const r = runner();
    const c = await capture(() => cli(["--schedule="], r.run, opts));
    expect(c.code).toBe(2);
    expect(c.err).toContain("upgrade:");
    expect(r.calls).toEqual([]);
  });
  test("win32 --schedule creates one task through the starter and calls no loginctl", async () => {
    const { opts } = setup();
    const r = runner();
    const c = await capture(() =>
      cli(["--schedule"], r.run, { ...opts, platform: "win32", execPath: "C:\\b\\bun.exe", script: "C:\\x\\plug\\dist\\upgrade.js", exists: (p) => p === "C:\\x\\plug\\bootstrap\\getty-bun.ps1" }),
    );
    expect(c.code).toBe(0);
    expect(r.calls).toEqual(["schtasks /Create /F /SC DAILY /ST 04:00 /TN getty-bun-upgrade /TR powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\\x\\plug\\bootstrap\\getty-bun.ps1 run dist/upgrade.js"]);
  });
  test("win32 with a too long install path exits 1 naming 261 and runs nothing", async () => {
    const { opts } = setup();
    const r = runner();
    const long = `C:\\${"d".repeat(250)}`;
    const c = await capture(() =>
      cli(["--schedule"], r.run, { ...opts, platform: "win32", execPath: "C:\\b\\bun.exe", script: `${long}\\dist\\upgrade.js`, exists: (p) => p === `${long}\\bootstrap\\getty-bun.ps1` }),
    );
    expect(c.code).toBe(1);
    expect(c.err).toContain("upgrade:");
    expect(c.err).toContain("261");
    expect(r.calls).toEqual([]);
  });
  test("a bad time exits 2 with an upgrade: line and runs nothing", async () => {
    const { opts } = setup();
    const r = runner();
    const c = await capture(() => cli(["--schedule=25:00"], r.run, opts));
    expect(c.code).toBe(2);
    expect(c.err).toContain("upgrade:");
    expect(r.calls).toEqual([]);
  });
  test("without a starter the schedule pins this Bun and says so", async () => {
    const { home, opts } = setup();
    const r = runner({ [linger("tester")]: { code: 0, out: "Linger=yes\n" } });
    const c = await capture(() => cli(["--schedule"], r.run, { ...opts, exists: () => false }));
    expect(c.code).toBe(0);
    expect(c.err).toContain("pins this Bun");
    expect(readFileSync(join(home, ".config/systemd/user/getty-bun-upgrade.service"), "utf8")).toContain("ExecStart=/opt/bun /x/plug/dist/upgrade.js");
  });
  test("darwin: the reset unload runs before the load, and a failing reset does not fail the install", async () => {
    const { home, opts } = setup();
    const abs = `${home}/Library/LaunchAgents/com.getty.getty-bun-upgrade.plist`;
    const r = runner({ [`launchctl unload ${abs}`]: { code: 1, out: "not loaded" } });
    const c = await capture(() => cli(["--schedule"], r.run, { ...opts, platform: "darwin" }));
    expect(c.code).toBe(0);
    expect(r.calls).toEqual([`launchctl unload ${abs}`, `launchctl load -w ${abs}`]);
    expect(existsSync(abs)).toBe(true);
  });
  test("a run writes its log under GETTY_HOME/logs/upgrade.log", async () => {
    const { home, opts } = setup();
    const r = runner({
      "claude auth status --json": { code: 0, out: FAR },
      "claude --version": { code: 0, out: "claude 1" },
      "claude plugin list --json": { code: 0, out: "[]" },
    });
    const c = await capture(() => cli(["--no-plugins"], r.run, opts));
    const log = join(home, "gh", "logs", "upgrade.log");
    expect(existsSync(log)).toBe(true);
    expect(readFileSync(log, "utf8")).toContain(NOW.toISOString());
    expect(c.out).toContain(NOW.toISOString());
  });
});
