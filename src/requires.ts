import { ConfigError } from "./yaml.js";

/** The contract version this package implements (`gettyBun.contractVersion`). */
export const CONTRACT_VERSION = 1;

export type RequiredHost = "codex" | "claude-code" | "hermes";
export type RequiredPlatform = "linux" | "darwin" | "windows";

const HOSTS: readonly string[] = ["codex", "claude-code", "hermes"];
const PLATFORMS: readonly string[] = ["linux", "darwin", "windows"];

/** An environment variable a consumer needs. `pattern` is an unanchored regular expression. */
export interface EnvRequirement {
  name: string;
  pattern?: string;
  optional?: boolean;
}

/** A program on PATH. `version` is a semver range; `versionArgs` default to `["--version"]`. */
export interface ToolRequirement {
  name: string;
  version?: string;
  versionArgs?: string[];
  optional?: boolean;
}

/**
 * The normalized `requires:` block of a consumer's YAML configuration. Every field is
 * optional; an absent field is not checked. {@link parseRequirements} produces it from the
 * YAML value and accepts it again as input.
 */
export interface Requirements {
  runtime?: { contractVersion?: number };
  /** A semver range checked against the Bun that runs the entry. */
  bun?: string;
  /** One of these hosts. */
  host?: RequiredHost[];
  /** One of these platforms. */
  platform?: RequiredPlatform[];
  env?: EnvRequirement[];
  tools?: ToolRequirement[];
}

/** One line of a check, in the `ack-doctor` format `name<TAB>status<TAB>detail`. */
export interface Finding {
  /** `runtime`, `bun`, `host`, `platform`, `env:NAME` or `tool:NAME`. */
  name: string;
  /** `missing`: a requirement is not met. `warn`: not met but optional, or not verifiable. */
  status: "ok" | "missing" | "warn";
  detail: string;
}

/** What the check looks at; each field defaults to the real process. */
export interface RequirementsContext {
  env?: Readonly<Record<string, string | undefined>>;
  /** The host the entry runs for. Absent: a `host` requirement is a `warn`. */
  host?: string;
  /** `linux`, `darwin`, `windows` (`process.platform` with `win32` mapped). */
  platform?: string;
  bunVersion?: string;
  contractVersion?: number;
  /** Find a program on PATH; default `Bun.which` with `env.PATH`. */
  which?: (name: string, env: Readonly<Record<string, string | undefined>>) => string | null;
  /** Run `command` and return its stdout and stderr, or `undefined` when it failed. */
  run?: (command: string[], env: Readonly<Record<string, string | undefined>>) => string | undefined;
}

// ---- parse -------------------------------------------------------------------------

type Where = { file?: string | undefined };

function bad(where: Where, path: string, reason: string): never {
  throw new ConfigError("CONFIG_INVALID", reason, { file: where.file, path });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function known(value: Record<string, unknown>, allowed: readonly string[], where: Where, path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) bad(where, path, `unknown key "${key}" (allowed: ${allowed.join(", ")})`);
  }
}

function oneOrMany(value: unknown, path: string, allowed: readonly string[], where: Where): string[] {
  const items = Array.isArray(value) ? value : [value];
  if (items.length === 0) bad(where, path, "the list is empty");
  return items.map((item, index) => {
    const here = Array.isArray(value) ? `${path}[${index}]` : path;
    if (typeof item !== "string" || !allowed.includes(item)) {
      bad(where, here, `must be one of ${allowed.join(", ")}`);
    }
    return item;
  });
}

const COMPARATOR = /^(?:[<>]=?|=|\^|~)?v?(?:\d+|[xX*])(?:\.(?:\d+|[xX*])){0,2}(?:-[0-9A-Za-z.-]+)?$/;

/** `Bun.semver.satisfies` accepts `>=foo` as true; accept only the range forms it understands. */
function checkRange(value: unknown, path: string, where: Where): string {
  if (typeof value !== "string" || value.trim() === "") bad(where, path, "must be a semver range string");
  const range = value.trim();
  for (const alternative of range.split("||")) {
    const tokens = alternative.trim().replace(/([<>]=?|=|\^|~)\s+/g, "$1").split(/\s+/);
    if (tokens.length === 0 || tokens.some((token) => !COMPARATOR.test(token))) {
      bad(where, path, `"${range}" is not a semver range (comparators >=, >, <=, <, =, ^, ~, x-ranges, || and spaces)`);
    }
  }
  return range;
}

function entries(
  value: unknown,
  path: string,
  where: Where,
): { name: string; spec: unknown; path: string }[] {
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const here = `${path}[${index}]`;
      if (typeof item === "string") return { name: item, spec: undefined, path: here };
      if (isRecord(item) && typeof item.name === "string") return { name: item.name, spec: item, path: here };
      return bad(where, here, "must be a name or a mapping with a name");
    });
  }
  if (isRecord(value)) {
    return Object.entries(value).map(([name, spec]) => ({ name, spec, path: `${path}.${name}` }));
  }
  return bad(where, path, "must be a list of names or a mapping name: spec");
}

function envEntry(entry: { name: string; spec: unknown; path: string }, where: Where): EnvRequirement {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.name)) bad(where, entry.path, `"${entry.name}" is not a variable name`);
  const result: EnvRequirement = { name: entry.name };
  const spec = entry.spec;
  if (spec === undefined || spec === null || spec === true) return result;
  let pattern: unknown = spec;
  if (isRecord(spec)) {
    known(spec, ["name", "pattern", "optional"], where, entry.path);
    pattern = spec.pattern;
    if (spec.optional !== undefined) {
      if (typeof spec.optional !== "boolean") bad(where, `${entry.path}.optional`, "must be true or false");
      if (spec.optional) result.optional = true;
    }
  }
  if (pattern !== undefined && pattern !== null) {
    if (typeof pattern !== "string") bad(where, entry.path, "the pattern must be a string");
    try {
      new RegExp(pattern);
    } catch (error) {
      bad(where, entry.path, `the pattern is not a regular expression: ${(error as Error).message}`);
    }
    result.pattern = pattern;
  }
  return result;
}

function toolEntry(entry: { name: string; spec: unknown; path: string }, where: Where): ToolRequirement {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(entry.name)) {
    bad(where, entry.path, `"${entry.name}" is not a program name (no path, no spaces)`);
  }
  const result: ToolRequirement = { name: entry.name };
  const spec = entry.spec;
  if (spec === undefined || spec === null || spec === true) return result;
  let version: unknown = spec;
  if (isRecord(spec)) {
    known(spec, ["name", "version", "versionArgs", "optional"], where, entry.path);
    version = spec.version;
    if (spec.optional !== undefined) {
      if (typeof spec.optional !== "boolean") bad(where, `${entry.path}.optional`, "must be true or false");
      if (spec.optional) result.optional = true;
    }
    if (spec.versionArgs !== undefined) {
      const args = spec.versionArgs;
      if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
        bad(where, `${entry.path}.versionArgs`, "must be a list of strings");
      }
      result.versionArgs = args as string[];
    }
  }
  if (version !== undefined && version !== null) result.version = checkRange(version, entry.path, where);
  return result;
}

/**
 * Validate the value of a `requires:` key and normalize it. Unknown keys, unknown hosts and
 * platforms, malformed ranges, patterns and names are a `CONFIG_INVALID` {@link ConfigError}
 * naming the key path: a typo must not pass as "nothing required".
 *
 * YAML shape (all keys optional):
 *
 * ```yaml
 * requires:
 *   runtime: { contractVersion: 1 }
 *   bun: ">=1.4.5"
 *   host: [codex, claude-code]        # or one string
 *   platform: [linux, darwin]
 *   env:
 *     HOME:                           # set and not empty
 *     API_URL: "^https://"            # set and matching
 *     DEBUG: { optional: true }
 *   tools:
 *     git: ">=2.30"
 *     rg:                             # on PATH
 *     jq: { version: ">=1.6", optional: true }
 * ```
 *
 * `env` and `tools` may also be a list of names or of `{name, ...}` mappings.
 */
export function parseRequirements(value: unknown, options: { file?: string } = {}): Requirements {
  const where: Where = { file: options.file };
  if (!isRecord(value)) return bad(where, "requires", "must be a mapping");
  known(value, ["runtime", "bun", "host", "platform", "env", "tools"], where, "requires");
  const result: Requirements = {};
  if (value.runtime !== undefined) {
    const runtime = value.runtime;
    if (!isRecord(runtime)) bad(where, "requires.runtime", "must be a mapping");
    known(runtime, ["contractVersion"], where, "requires.runtime");
    const out: { contractVersion?: number } = {};
    if (runtime.contractVersion !== undefined) {
      if (!Number.isInteger(runtime.contractVersion)) bad(where, "requires.runtime.contractVersion", "must be an integer");
      out.contractVersion = runtime.contractVersion as number;
    }
    result.runtime = out;
  }
  if (value.bun !== undefined) result.bun = checkRange(value.bun, "requires.bun", where);
  if (value.host !== undefined) result.host = oneOrMany(value.host, "requires.host", HOSTS, where) as RequiredHost[];
  if (value.platform !== undefined) {
    result.platform = oneOrMany(value.platform, "requires.platform", PLATFORMS, where) as RequiredPlatform[];
  }
  if (value.env !== undefined) result.env = entries(value.env, "requires.env", where).map((e) => envEntry(e, where));
  if (value.tools !== undefined) result.tools = entries(value.tools, "requires.tools", where).map((e) => toolEntry(e, where));
  return result;
}

/** The normalized `requires:` block of a parsed configuration, or `undefined` without one. */
export function requirementsOf(config: unknown, options: { file?: string } = {}): Requirements | undefined {
  if (!isRecord(config) || config.requires === undefined || config.requires === null) return undefined;
  return parseRequirements(config.requires, options);
}

// ---- check -------------------------------------------------------------------------

function defaultPlatform(): string {
  return process.platform === "win32" ? "windows" : process.platform;
}

function defaultWhich(name: string, env: Readonly<Record<string, string | undefined>>): string | null {
  const PATH = env.PATH ?? env.Path ?? "";
  return Bun.which(name, { PATH });
}

function defaultRun(command: string[], env: Readonly<Record<string, string | undefined>>): string | undefined {
  try {
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) if (value !== undefined) clean[key] = value;
    const result = Bun.spawnSync(command, { env: clean, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 5000, windowsHide: true });
    if (!result.success) return undefined;
    return `${result.stdout.toString()}\n${result.stderr.toString()}`;
  } catch {
    return undefined;
  }
}

/** `2.43.0.windows.1` or `jq-1.7.1` or `git version 2.43` to `2.43.0`; `undefined` without one. */
function versionIn(output: string): string | undefined {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  return m === null ? undefined : `${m[1]}.${m[2]}.${m[3] ?? "0"}`;
}

function oneLine(text: string): string {
  return text.replace(/[\t\r\n]+/g, " ").trim();
}

/**
 * Check a `requires:` block (the raw YAML value or a {@link Requirements}) against the
 * machine and return the findings in the order runtime, bun, host, platform, env, tools.
 * Throws a {@link ConfigError} when the block itself is malformed. It reads the
 * environment, `Bun.version` and PATH; a tool with a version range is run once with
 * `--version` (5 s limit); nothing else is run, nothing is installed.
 *
 * A finding's detail never contains an environment variable's value.
 */
export function checkRequirements(requires: unknown, context: RequirementsContext = {}): Finding[] {
  const req = parseRequirements(requires);
  const env = context.env ?? process.env;
  const findings: Finding[] = [];
  const add = (name: string, status: Finding["status"], detail: string): void => {
    findings.push({ name, status, detail: oneLine(detail) });
  };

  if (req.runtime?.contractVersion !== undefined) {
    const have = context.contractVersion ?? CONTRACT_VERSION;
    const want = req.runtime.contractVersion;
    add("runtime", want === have ? "ok" : "missing", want === have ? `contractVersion ${have}` : `contractVersion ${want} required, this runtime implements ${have}`);
  }
  if (req.bun !== undefined) {
    const have = context.bunVersion ?? Bun.version;
    const ok = Bun.semver.satisfies(have, req.bun);
    add("bun", ok ? "ok" : "missing", ok ? `${have} satisfies ${req.bun}` : `${have} does not satisfy ${req.bun}`);
  }
  if (req.host !== undefined) {
    const list = req.host.join(", ");
    if (context.host === undefined) add("host", "warn", `host not known; requires one of ${list}`);
    else if (req.host.includes(context.host as RequiredHost)) add("host", "ok", context.host);
    else add("host", "missing", `${context.host} is not one of ${list}`);
  }
  if (req.platform !== undefined) {
    const have = context.platform ?? defaultPlatform();
    const ok = req.platform.includes(have as RequiredPlatform);
    add("platform", ok ? "ok" : "missing", ok ? have : `${have} is not one of ${req.platform.join(", ")}`);
  }
  for (const entry of req.env ?? []) {
    const name = `env:${entry.name}`;
    const miss: Finding["status"] = entry.optional === true ? "warn" : "missing";
    const value = env[entry.name];
    if (value === undefined || value === "") add(name, miss, `${entry.name} is not set`);
    else if (entry.pattern !== undefined && !new RegExp(entry.pattern).test(value)) {
      add(name, miss, `${entry.name} does not match /${entry.pattern}/`);
    } else add(name, "ok", entry.pattern === undefined ? `${entry.name} is set` : `${entry.name} is set and matches /${entry.pattern}/`);
  }
  const which = context.which ?? defaultWhich;
  const run = context.run ?? defaultRun;
  for (const tool of req.tools ?? []) {
    const name = `tool:${tool.name}`;
    const miss: Finding["status"] = tool.optional === true ? "warn" : "missing";
    const path = which(tool.name, env);
    if (path === null) {
      add(name, miss, `${tool.name} is not on PATH`);
      continue;
    }
    if (tool.version === undefined) {
      add(name, "ok", path);
      continue;
    }
    const output = run([path, ...(tool.versionArgs ?? ["--version"])], env);
    const have = output === undefined ? undefined : versionIn(output);
    if (have === undefined) add(name, "warn", `${path}: no version found in the output of ${(tool.versionArgs ?? ["--version"]).join(" ")}`);
    else if (Bun.semver.satisfies(have, tool.version)) add(name, "ok", `${have} satisfies ${tool.version}`);
    else add(name, miss, `${have} does not satisfy ${tool.version}`);
  }
  return findings;
}

/** `name<TAB>status<TAB>detail` per finding, each line ended by `\n`; the `ack-doctor` format. */
export function formatFindings(findings: readonly Finding[]): string {
  return findings.map((f) => `${f.name}\t${f.status}\t${oneLine(f.detail)}\n`).join("");
}

/** No finding is `missing`. A `warn` does not fail a check. */
export function requirementsMet(findings: readonly Finding[]): boolean {
  return findings.every((f) => f.status !== "missing");
}
