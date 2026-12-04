// YAML fixtures for a consumer's tests: a temporary directory and files in the shapes a
// Windows editor produces (CRLF line ends, a BOM). Pair it with `@getty/agent-bun-runtime/config`.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTree, track } from "./env.js";

export interface YamlFixtureOptions {
  /** Line ends of the written file; the text is normalized first. Default `lf`. */
  eol?: "lf" | "crlf";
  /** Start the file with a UTF-8 byte order mark. Default false. */
  bom?: boolean;
}

/** `text` with every line end `\r\n`, whatever it had. */
export function withCrlf(text: string): string {
  return text.replace(/\r\n?|\n/g, "\r\n");
}

/** A fresh temporary directory with the prefix `abr-yaml-`, removed by the next `cleanupAll()`. */
export function yamlDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "abr-yaml-"));
  track(() => removeTree(dir));
  return dir;
}

/** Write `text` to `dir/name` as UTF-8 with the line ends and BOM asked for; returns the path. */
export function writeYaml(dir: string, name: string, text: string, options: YamlFixtureOptions = {}): string {
  const body = options.eol === "crlf" ? withCrlf(text) : text.replace(/\r\n?/g, "\n");
  const path = join(dir, name);
  writeFileSync(path, `${options.bom === true ? "\ufeff" : ""}${body}`, "utf8");
  return path;
}
