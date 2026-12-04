import { readFileSync } from "node:fs";
import { AgentRuntimeError, type ErrorCode } from "./errors.js";

/**
 * A configuration failure of the `./config` module: YAML that does not parse, YAML that
 * breaks a strict rule, a malformed `requires:` block or an unreadable file. `file`, `line`
 * and `column` (1-based) are set when they are known; `path` names the key path of a
 * malformed value (`requires.tools.git.version`). The message carries the same place.
 *
 * A strict-rule position is exact. A syntax error has no position from Bun (see
 * {@link parseYaml}): `line` and `column` are found by re-parsing prefixes of the text and
 * point at the construct that cannot be completed, so they can be one construct early.
 */
export class ConfigError extends AgentRuntimeError {
  override readonly name: string = "ConfigError";
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly path?: string;
  /** The message without the place prefix. */
  readonly reason: string;

  constructor(
    code: Extract<ErrorCode, "CONFIG_INVALID" | "CONFIG_UNREADABLE">,
    reason: string,
    where: { file?: string | undefined; line?: number | undefined; column?: number | undefined; path?: string | undefined } = {},
    options?: { cause?: unknown },
  ) {
    super(code, "config", `${place(where)}${reason}`, options);
    this.reason = reason;
    if (where.file !== undefined) this.file = where.file;
    if (where.line !== undefined) this.line = where.line;
    if (where.column !== undefined) this.column = where.column;
    if (where.path !== undefined) this.path = where.path;
  }
}

function place(where: { file?: string | undefined; line?: number | undefined; column?: number | undefined; path?: string | undefined }): string {
  let at = "";
  if (where.file !== undefined) {
    at = where.file;
    if (where.line !== undefined) at += `:${where.line}${where.column !== undefined ? `:${where.column}` : ""}`;
  } else if (where.line !== undefined) {
    at = `line ${where.line}${where.column !== undefined ? `, column ${where.column}` : ""}`;
  }
  if (where.path !== undefined) at += `${at === "" ? "" : " "}${where.path}`;
  return at === "" ? "" : `${at}: `;
}

/** Which strict rules {@link parseYaml} enforces. */
export interface StrictRules {
  /** A key twice in one mapping (Bun keeps the last without a word). */
  duplicateKeys?: boolean;
  /** Anchors (`&a`), aliases (`*a`) and merge keys (`<<: *a`). */
  anchors?: boolean;
  /** Tags (`!!str`, `!local`). */
  tags?: boolean;
  /** More than one document (`---` after content, or content after `...`). */
  multiDocument?: boolean;
  /** Explicit keys (`? key`), which the duplicate-key check does not follow. */
  complexKeys?: boolean;
}

export interface ParseYamlOptions {
  /** Named in errors. */
  file?: string;
  /**
   * `true` turns every {@link StrictRules} rule on; an object turns on exactly the rules it
   * lists as `true`; `false` or absent is Bun's parser as it is.
   */
  strict?: boolean | StrictRules;
}

/** A syntax error is located by re-parsing prefixes; above this many lines it stays unlocated. */
const LOCATE_MAX_LINES = 2000;

/**
 * Parse YAML 1.2 text with `Bun.YAML.parse` (a leading BOM and CRLF line ends are fine; a
 * text with several documents returns an array). Returns `unknown`: the caller validates.
 *
 * Without `strict` this is Bun's parser: a duplicate key silently keeps the last value, an
 * alias shares the anchored object. Bun's own `line`/`column` on a syntax error are the
 * position of the JavaScript call, not of the YAML (measured on 1.4.5, `docs/adr/0015`), so
 * they are not used: the error's position comes from {@link ConfigError}.
 *
 * Every failure is a {@link ConfigError} with code `CONFIG_INVALID`.
 */
export function parseYaml(text: string, options: ParseYamlOptions = {}): unknown {
  const source = normalize(text);
  const rules = strictRules(options.strict);
  let value: unknown;
  try {
    value = Bun.YAML.parse(source);
  } catch (error) {
    const reason = errorReason(error);
    const at = locateSyntaxError(source);
    throw new ConfigError("CONFIG_INVALID", reason, { file: options.file, ...at }, { cause: error });
  }
  if (rules !== undefined) {
    const hit = scanStrict(source, rules);
    if (hit !== undefined) {
      throw new ConfigError("CONFIG_INVALID", hit.message, { file: options.file, ...hit.at });
    }
  }
  return value;
}

/**
 * Read a file and {@link parseYaml} it, synchronously. A missing or unreadable file or
 * bytes that are not UTF-8 are `CONFIG_UNREADABLE`; the file is named in every error.
 */
export function readYamlFile(path: string, options: Omit<ParseYamlOptions, "file"> = {}): unknown {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new ConfigError("CONFIG_UNREADABLE", `cannot read the file${typeof code === "string" ? ` (${code})` : ""}`, { file: path }, { cause: error });
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new ConfigError("CONFIG_UNREADABLE", "the file is not UTF-8", { file: path }, { cause: error });
  }
  return parseYaml(text, { ...options, file: path });
}

/**
 * Write a value as YAML (`Bun.YAML.stringify`), two spaces of indent by default, with a
 * final newline. A value Bun cannot represent is a `CONFIG_INVALID` error.
 */
export function stringifyYaml(value: unknown, options: { indent?: number } = {}): string {
  try {
    const text = Bun.YAML.stringify(value, null, options.indent ?? 2);
    if (typeof text !== "string") throw new TypeError("the value has no YAML form");
    return text.endsWith("\n") ? text : `${text}\n`;
  } catch (error) {
    throw new ConfigError("CONFIG_INVALID", `cannot stringify: ${errorReason(error)}`, {}, { cause: error });
  }
}

// ---- text and errors ---------------------------------------------------------------

/** No BOM, one `\n` for every line end: positions then count the same on every platform. */
function normalize(text: string): string {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, "\n");
}

function errorReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^YAML Parse error:\s*/, "").replace(/\s+/g, " ").trim() || "invalid YAML";
}

function parses(text: string): boolean {
  try {
    Bun.YAML.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Bun gives no usable position, so find one: the longest line prefix that still parses ends
 * just before the failing line, and the longest character prefix of that line that parses
 * ends just before the failing column. A construct that spans lines (a flow sequence) fails
 * at its first line; so the position can be where the construct starts.
 */
function locateSyntaxError(text: string): { line?: number; column?: number } {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  if (lines.length === 0 || lines.length > LOCATE_MAX_LINES) return {};
  let good = lines.length - 1;
  while (good > 0 && !parses(lines.slice(0, good).join("\n"))) good--;
  const head = good === 0 ? "" : `${lines.slice(0, good).join("\n")}\n`;
  const failing = lines[good]!;
  let column = failing.length;
  while (column > 0 && !parses(head + failing.slice(0, column))) column--;
  return { line: good + 1, column: column + 1 };
}

// ---- the strict scan ---------------------------------------------------------------

type RuleName = keyof StrictRules;

function strictRules(strict: boolean | StrictRules | undefined): Required<StrictRules> | undefined {
  if (strict === undefined || strict === false) return undefined;
  const all = { duplicateKeys: true, anchors: true, tags: true, multiDocument: true, complexKeys: true };
  if (strict === true) return all;
  return {
    duplicateKeys: strict.duplicateKeys === true,
    anchors: strict.anchors === true,
    tags: strict.tags === true,
    multiDocument: strict.multiDocument === true,
    complexKeys: strict.complexKeys === true,
  };
}

interface Hit {
  message: string;
  at: { line: number; column: number };
}

class Stop {
  constructor(readonly hit: Hit) {}
}

/**
 * Looks for what Bun's parser accepts quietly. It runs only on text Bun parsed, so it can
 * assume valid YAML and follows a small structure: block mappings by indent and `- `
 * markers, flow collections, quoted scalars, block and multi-line plain scalars (skipped).
 * It reports the first enabled violation in document order, or `undefined`.
 */
function scanStrict(text: string, rules: Required<StrictRules>): Hit | undefined {
  try {
    new StrictScanner(text, rules).run();
  } catch (stop) {
    if (stop instanceof Stop) return stop.hit;
    throw stop;
  }
  return undefined;
}

class StrictScanner {
  private readonly starts: number[] = [0];

  constructor(
    private readonly text: string,
    private readonly rules: Required<StrictRules>,
  ) {
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") this.starts.push(i + 1);
  }

  private at(offset: number): { line: number; column: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - this.starts[lo]! + 1 };
  }

  private report(rule: RuleName, offset: number, message: string): void {
    if (this.rules[rule]) throw new Stop({ message, at: this.at(offset) });
  }

  private lineOf(offset: number): number {
    return this.at(offset).line - 1;
  }

  /** The offset of the end of line `i` (before its `\n`). */
  private lineEnd(i: number): number {
    return i + 1 < this.starts.length ? this.starts[i + 1]! - 1 : this.text.length;
  }

  /** An anchor, alias or tag at the start of a value or key. */
  private token(offset: number): void {
    const c = this.text[offset];
    if (c === "&") this.report("anchors", offset, "anchors are not allowed (strict)");
    else if (c === "*") this.report("anchors", offset, "aliases are not allowed (strict)");
    else if (c === "!") this.report("tags", offset, "tags are not allowed (strict)");
  }

  run(): void {
    const { text } = this;
    const scopes: { col: number; keys: Set<string> }[] = [];
    let skipAbove: number | undefined;
    let sawContent = false;
    let sawStart = false;
    let ended = false;
    let i = 0;
    while (i < this.starts.length) {
      const ls = this.starts[i]!;
      const le = this.lineEnd(i);
      const line = text.slice(ls, le);
      const indent = /^ */.exec(line)![0].length;
      const content = line.slice(indent);
      if (skipAbove !== undefined) {
        if (content.trim() === "" || indent > skipAbove) {
          i++;
          continue;
        }
        skipAbove = undefined;
      }
      if (content.trim() === "" || content.startsWith("#")) {
        i++;
        continue;
      }
      if (indent === 0 && !sawContent && !sawStart && line.startsWith("%")) {
        i++;
        continue;
      }
      if (indent === 0 && /^(---|\.\.\.)(?=\s|$)/.test(line)) {
        if (line.startsWith("---")) {
          if (sawContent || sawStart || ended) this.report("multiDocument", ls, "more than one document (strict)");
          sawStart = true;
          const tail = line.slice(3);
          const first = tail.search(/\S/);
          if (first >= 0 && tail[first] !== "#") {
            sawContent = true;
            this.token(ls + 3 + first);
          }
        } else {
          ended = true;
        }
        scopes.length = 0;
        i++;
        continue;
      }
      if (ended) this.report("multiDocument", ls + indent, "content after the end of the document (strict)");
      sawContent = true;
      while (scopes.length > 0 && scopes[scopes.length - 1]!.col > indent) scopes.pop();

      // Sequence markers, then the content of the item.
      let col = indent;
      let parent = indent;
      for (;;) {
        const rest = line.slice(col);
        if (rest !== "-" && !rest.startsWith("- ")) break;
        parent = col;
        col += 1;
        while (line[col] === " ") col++;
        if (col >= line.length) break;
      }
      const rest = line.slice(col);
      if (rest === "" || rest.startsWith("#")) {
        i++;
        continue;
      }
      const base = ls + col;
      this.token(base);
      if (rest === "?" || rest.startsWith("? ")) {
        this.report("complexKeys", base, "explicit keys (`? `) are not allowed (strict)");
        i++;
        continue;
      }
      let valueOffset = base;
      let valueParent = parent;
      const key = this.blockKey(rest);
      if (key !== undefined) {
        let scope = scopes[scopes.length - 1];
        if (scope === undefined || scope.col < col) {
          scope = { col, keys: new Set() };
          scopes.push(scope);
        }
        if (scope.keys.has(key.name)) this.report("duplicateKeys", base, `duplicate key "${key.name}" (strict)`);
        scope.keys.add(key.name);
        valueOffset = base + key.valueFrom;
        valueParent = col;
      }
      const afterKey = key === undefined ? rest : rest.slice(key.valueFrom);
      const lead = afterKey.search(/\S/);
      if (lead < 0 || afterKey[lead] === "#") {
        i++;
        continue;
      }
      valueOffset += lead;
      this.token(valueOffset);
      // With a rule off, an anchor or tag in front of the value is skipped, not the value.
      while (text[valueOffset] === "&" || text[valueOffset] === "!") {
        while (valueOffset < le && !/\s/.test(text[valueOffset]!)) valueOffset++;
        while (text[valueOffset] === " " || text[valueOffset] === "\t") valueOffset++;
      }
      if (valueOffset >= le || text[valueOffset] === "#") {
        i++;
        continue;
      }
      const first = text[valueOffset]!;
      if (first === "|" || first === ">") {
        skipAbove = valueParent;
        i++;
      } else if (first === '"' || first === "'") {
        const end = this.quoted(valueOffset);
        i = Math.max(i, this.lineOf(Math.max(end - 1, 0))) + 1;
      } else if (first === "[" || first === "{") {
        const end = this.flow(valueOffset);
        i = Math.max(i, this.lineOf(Math.max(end - 1, 0))) + 1;
      } else {
        skipAbove = valueParent;
        i++;
      }
    }
  }

  /** `key:` at the start of `rest` (one line): the key text and where the value starts. */
  private blockKey(rest: string): { name: string; valueFrom: number } | undefined {
    const q = rest[0];
    if (q === '"' || q === "'") {
      let j = 1;
      while (j < rest.length) {
        if (q === '"' && rest[j] === "\\") j += 2;
        else if (q === "'" && rest[j] === "'" && rest[j + 1] === "'") j += 2;
        else if (rest[j] === q) break;
        else j++;
      }
      if (j >= rest.length) return undefined;
      let k = j + 1;
      while (rest[k] === " " || rest[k] === "\t") k++;
      if (rest[k] !== ":" || (k + 1 < rest.length && !/\s/.test(rest[k + 1]!))) return undefined;
      return { name: unquote(rest.slice(0, j + 1)), valueFrom: k + 1 };
    }
    if (q === "[" || q === "{") return undefined;
    const colon = rest.search(/:(?:\s|$)/);
    if (colon < 0) return undefined;
    const comment = rest.search(/(?:^|\s)#/);
    if (comment >= 0 && comment < colon) return undefined;
    return { name: rest.slice(0, colon).trim(), valueFrom: colon + 1 };
  }

  /** The offset after the quoted scalar that starts at `offset` (possibly several lines). */
  private quoted(offset: number): number {
    const { text } = this;
    const q = text[offset];
    let j = offset + 1;
    while (j < text.length) {
      if (q === '"' && text[j] === "\\") j += 2;
      else if (q === "'" && text[j] === "'" && text[j + 1] === "'") j += 2;
      else if (text[j] === q) return j + 1;
      else j++;
    }
    return text.length;
  }

  /** The offset after the flow collection that starts at `offset`. */
  private flow(offset: number): number {
    const { text } = this;
    const stack: { kind: string; keys: Set<string>; key: boolean }[] = [];
    let o = offset;
    while (o < text.length) {
      const c = text[o]!;
      const top = stack[stack.length - 1];
      if (c === " " || c === "\t" || c === "\n") {
        o++;
      } else if (c === "#" && (o === 0 || /\s/.test(text[o - 1]!))) {
        while (o < text.length && text[o] !== "\n") o++;
      } else if (c === "[" || c === "{") {
        stack.push({ kind: c, keys: new Set(), key: true });
        o++;
      } else if (c === "]" || c === "}") {
        stack.pop();
        o++;
        if (stack.length === 0) return o;
      } else if (c === ",") {
        if (top !== undefined) top.key = true;
        o++;
      } else if (c === ":") {
        if (top !== undefined) top.key = false;
        o++;
      } else if (c === "&" || c === "*" || c === "!") {
        this.token(o);
        while (o < text.length && !/[\s,[\]{}]/.test(text[o]!)) o++;
      } else {
        const start = o;
        let name: string;
        if (c === '"' || c === "'") {
          o = this.quoted(o);
          name = unquote(text.slice(start, o));
        } else {
          while (o < text.length) {
            const d = text[o]!;
            if (d === "," || d === "[" || d === "]" || d === "{" || d === "}") break;
            if (d === ":" && (o + 1 >= text.length || /[\s,[\]{}]/.test(text[o + 1]!))) break;
            if (d === "#" && /\s/.test(text[o - 1] ?? " ")) break;
            o++;
          }
          name = text.slice(start, o).trim().replace(/\s+/g, " ");
        }
        if (top !== undefined && top.kind === "{" && top.key) {
          if (top.keys.has(name)) this.report("duplicateKeys", start, `duplicate key "${name}" (strict)`);
          top.keys.add(name);
        }
      }
    }
    return text.length;
  }
}

function unquote(raw: string): string {
  if (raw.startsWith("'")) return raw.slice(1, -1).replace(/''/g, "'");
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "string") return value;
  } catch {
    // YAML escapes JSON lacks (\x41, \e): compare the raw text, which is equal for equal keys.
  }
  return raw.slice(1, -1);
}
