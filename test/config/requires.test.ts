import { afterEach, describe, expect, test } from "bun:test";
import {
  ConfigError,
  checkRequirements,
  formatFindings,
  parseRequirements,
  parseYaml,
  requirementsMet,
  requirementsOf,
  type RequirementsContext,
} from "../../src/config.js";
import { cleanupAll, writeYaml, yamlDir } from "../../src/testing/index.js";
import { readYamlFile } from "../../src/config.js";

afterEach(cleanupAll);

const base: RequirementsContext = {
  env: { PATH: "/x", HOME: "/home/u", API_URL: "https://api.example", SECRET: "hunter2" },
  host: "codex",
  platform: "linux",
  bunVersion: "1.4.5",
  contractVersion: 1,
  which: (name) => (["git", "rg", "jq"].includes(name) ? `/x/${name}` : null),
  run: (command) => (command[0] === "/x/git" ? "git version 2.43.0.windows.1\n" : command[0] === "/x/jq" ? "jq-1.7.1\n" : "garbled\n"),
};

function invalid(value: unknown): ConfigError {
  try {
    parseRequirements(value, { file: "c.yaml" });
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("expected a ConfigError");
}

const by = (findings: ReturnType<typeof checkRequirements>) => Object.fromEntries(findings.map((f) => [f.name, f]));

describe("parseRequirements", () => {
  test("normalizes every accepted shape", () => {
    expect(
      parseRequirements({
        runtime: { contractVersion: 1 },
        bun: ">=1.4.5",
        host: "codex",
        platform: ["linux", "windows"],
        env: { HOME: null, API_URL: "^https://", DEBUG: { optional: true } },
        tools: { git: ">=2.30", rg: null, jq: { version: ">=1.6", optional: true, versionArgs: ["-V"] } },
      }),
    ).toEqual({
      runtime: { contractVersion: 1 },
      bun: ">=1.4.5",
      host: ["codex"],
      platform: ["linux", "windows"],
      env: [{ name: "HOME" }, { name: "API_URL", pattern: "^https://" }, { name: "DEBUG", optional: true }],
      tools: [{ name: "git", version: ">=2.30" }, { name: "rg" }, { name: "jq", version: ">=1.6", optional: true, versionArgs: ["-V"] }],
    });
    expect(parseRequirements({ env: ["A", { name: "B", pattern: "x" }], tools: ["git"] })).toEqual({
      env: [{ name: "A" }, { name: "B", pattern: "x" }],
      tools: [{ name: "git" }],
    });
  });

  test("its output is accepted as input again", () => {
    const once = parseRequirements({ bun: "^1.4", host: ["codex"], env: { A: "x" }, tools: { git: ">=2" } });
    expect(parseRequirements(once)).toEqual(once);
  });

  test("rejects what would pass as 'nothing required'", () => {
    expect(invalid({ tool: { git: null } }).message).toContain('unknown key "tool"');
    expect(invalid({ host: "cursor" }).path).toBe("requires.host");
    expect(invalid({ platform: ["win32"] }).message).toContain("one of linux, darwin, windows");
    expect(invalid({ bun: ">=foo" }).path).toBe("requires.bun");
    expect(invalid({ bun: "1.2.3 - 2.0.0" }).code).toBe("CONFIG_INVALID");
    expect(invalid({ bun: 1 }).message).toContain("semver range");
    expect(invalid({ env: { "1BAD": null } }).path).toBe("requires.env.1BAD");
    expect(invalid({ env: { A: "(" } }).message).toContain("regular expression");
    expect(invalid({ tools: { "../evil": null } }).message).toContain("program name");
    expect(invalid({ tools: { "a b": null } }).code).toBe("CONFIG_INVALID");
    expect(invalid({ tools: { git: { versoin: ">=2" } } }).message).toContain('unknown key "versoin"');
    expect(invalid({ runtime: { contractVersion: "1" } }).path).toBe("requires.runtime.contractVersion");
    expect(invalid("codex").message).toContain("mapping");
    expect(invalid({ host: [] }).message).toContain("empty");
    expect(invalid({ env: { A: { optional: "yes" } } }).path).toBe("requires.env.A.optional");
    expect(invalid({ tools: [{ version: ">=1" }] }).path).toBe("requires.tools[0]");
  });

  test("the error names the file and the key path", () => {
    const error = invalid({ tools: { git: ">=zzz" } });
    expect(error.file).toBe("c.yaml");
    expect(error.message).toStartWith("c.yaml requires.tools.git: ");
  });

  test("accepts common ranges", () => {
    for (const range of [">=1.4.5", "^1.2", "~1.4.0", "1.4.x", "*", ">= 1.2 < 2", "1.3 || >=1.4.5", "=1.4.5", "v1.4"]) {
      expect(parseRequirements({ bun: range }).bun).toBe(range);
    }
  });
});

describe("requirementsOf", () => {
  test("takes the requires key of a parsed document", () => {
    expect(requirementsOf(parseYaml("name: x\nrequires:\n  host: claude-code\n"))).toEqual({ host: ["claude-code"] });
    expect(requirementsOf({ name: "x" })).toBeUndefined();
    expect(requirementsOf(null)).toBeUndefined();
    expect(requirementsOf(["requires"])).toBeUndefined();
    expect(() => requirementsOf({ requires: "x" })).toThrow(ConfigError);
  });
});

describe("checkRequirements", () => {
  test("everything met", () => {
    const findings = checkRequirements(
      {
        runtime: { contractVersion: 1 },
        bun: ">=1.4.5",
        host: ["codex", "claude-code"],
        platform: "linux",
        env: { HOME: null, API_URL: "^https://" },
        tools: { git: ">=2.30", rg: null },
      },
      base,
    );
    expect(findings.map((f) => `${f.name}:${f.status}`)).toEqual([
      "runtime:ok",
      "bun:ok",
      "host:ok",
      "platform:ok",
      "env:HOME:ok",
      "env:API_URL:ok",
      "tool:git:ok",
      "tool:rg:ok",
    ]);
    expect(requirementsMet(findings)).toBe(true);
    expect(by(findings)["bun"]!.detail).toBe("1.4.5 satisfies >=1.4.5");
    expect(by(findings)["tool:git"]!.detail).toBe("2.43.0 satisfies >=2.30");
  });

  test("each thing that is not met is missing", () => {
    const findings = checkRequirements(
      {
        runtime: { contractVersion: 2 },
        bun: ">=1.5",
        host: "claude-code",
        platform: ["darwin", "windows"],
        env: { NOPE: null, API_URL: "^http://", EMPTY: null },
        tools: { git: ">=3", nothere: null },
      },
      { ...base, env: { ...base.env, EMPTY: "" } },
    );
    const f = by(findings);
    for (const name of ["runtime", "bun", "host", "platform", "env:NOPE", "env:API_URL", "env:EMPTY", "tool:git", "tool:nothere"]) {
      expect([name, f[name]!.status]).toEqual([name, "missing"]);
    }
    expect(f["runtime"]!.detail).toBe("contractVersion 2 required, this runtime implements 1");
    expect(f["tool:nothere"]!.detail).toBe("nothere is not on PATH");
    expect(f["tool:git"]!.detail).toBe("2.43.0 does not satisfy >=3");
    expect(requirementsMet(findings)).toBe(false);
  });

  test("optional things and unverifiable ones are a warn, which does not fail", () => {
    const findings = checkRequirements(
      {
        host: "codex",
        env: { DEBUG: { optional: true } },
        tools: { jq: { version: ">=9", optional: true }, rg: { version: ">=1" }, ghost: { optional: true } },
      },
      { ...base, host: undefined as unknown as string },
    );
    const f = by(findings);
    expect(f["host"]!.status).toBe("warn");
    expect(f["env:DEBUG"]!.status).toBe("warn");
    expect(f["tool:jq"]!.status).toBe("warn");
    expect(f["tool:jq"]!.detail).toBe("1.7.1 does not satisfy >=9");
    expect(f["tool:rg"]!.status).toBe("warn");
    expect(f["tool:rg"]!.detail).toContain("no version found");
    expect(f["tool:ghost"]!.status).toBe("warn");
    expect(requirementsMet(findings)).toBe(true);
  });

  test("a value of the environment is never in a finding", () => {
    for (const requires of [{ env: { SECRET: "^nomatch" } }, { env: { SECRET: "^hunter" } }, { env: ["SECRET"] }]) {
      const text = formatFindings(checkRequirements(requires, base));
      expect(text).not.toContain("hunter2");
    }
  });

  test("a malformed block throws before anything runs", () => {
    let ran = false;
    expect(() => checkRequirements({ tools: { git: ">=zzz" } }, { ...base, run: () => ((ran = true), "") })).toThrow(ConfigError);
    expect(ran).toBe(false);
  });

  test("an empty block has no findings", () => {
    expect(checkRequirements({}, base)).toEqual([]);
  });

  test("without a context it looks at this process", () => {
    const platform = process.platform === "win32" ? "windows" : process.platform;
    const f = by(checkRequirements({ bun: `>=${Bun.version}`, platform, env: ["PATH"].filter(() => (process.env.PATH ?? "") !== "") }));
    expect(f["bun"]!.status).toBe("ok");
    expect(f["platform"]!.status).toBe("ok");
  });

  test("the default tool lookup and version probe find this Bun", () => {
    const execName = process.execPath.split(/[\\/]/).pop()!.replace(/\.exe$/i, "");
    const dir = process.execPath.slice(0, process.execPath.length - process.execPath.split(/[\\/]/).pop()!.length - 1);
    const f = by(checkRequirements({ tools: { [execName]: `>=${Bun.version}` } }, { env: { PATH: dir } }));
    expect(f[`tool:${execName}`]!.status).toBe("ok");
    const none = by(checkRequirements({ tools: { [execName]: null } }, { env: { PATH: "" } }));
    expect(none[`tool:${execName}`]!.status).toBe("missing");
  });
});

describe("formatFindings", () => {
  test("name TAB status TAB detail per line, no stray tabs or newlines", () => {
    const text = formatFindings([
      { name: "bun", status: "ok", detail: "1.4.5" },
      { name: "x", status: "warn", detail: "a\tb\nc" },
    ]);
    expect(text).toBe("bun\tok\t1.4.5\nx\twarn\ta b c\n");
    for (const line of text.trimEnd().split("\n")) expect(line.split("\t")).toHaveLength(3);
  });
});

describe("from a file", () => {
  test("a CRLF config with a BOM, strict, to findings", () => {
    const dir = yamlDir();
    const path = writeYaml(
      dir,
      "plugin.yaml",
      "name: demo\nrequires:\n  bun: \">=1.4.5\"\n  host: [codex]\n  env:\n    HOME:\n  tools:\n    git: \">=2.30\"\n",
      { eol: "crlf", bom: true },
    );
    const config = readYamlFile(path, { strict: true });
    const findings = checkRequirements(requirementsOf(config, { file: path }), base);
    expect(formatFindings(findings)).toBe(
      "bun\tok\t1.4.5 satisfies >=1.4.5\nhost\tok\tcodex\nenv:HOME\tok\tHOME is set\ntool:git\tok\t2.43.0 satisfies >=2.30\n",
    );
  });

  test("a malformed requires in a file names the file", () => {
    const dir = yamlDir();
    const path = writeYaml(dir, "bad.yaml", "requires:\n  hosts: codex\n");
    expect(() => requirementsOf(readYamlFile(path), { file: path })).toThrow(`${path} requires: unknown key "hosts"`);
  });
});
