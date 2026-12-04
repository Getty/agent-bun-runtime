import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, parseYaml, readYamlFile, stringifyYaml } from "../../src/config.js";
import { AgentRuntimeError } from "../../src/index.js";
import { cleanupAll, withCrlf, writeYaml, yamlDir, type YamlFixtureOptions } from "../../src/testing/index.js";

afterEach(cleanupAll);

function failure(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error("expected a ConfigError");
}

describe("parseYaml", () => {
  test("parses a mapping, a sequence and scalars like Bun", () => {
    expect(parseYaml("a: 1\nb:\n  - x\n  - y\nc: 'q'\n")).toEqual({ a: 1, b: ["x", "y"], c: "q" });
  });

  test("CRLF and a BOM change no value", () => {
    const text = "a: 1\nb:\n  - x\nc: |\n  l1\n  l2\n";
    expect(parseYaml(withCrlf(text))).toEqual(parseYaml(text));
    expect(parseYaml(`\ufeff${withCrlf(text)}`)).toEqual({ a: 1, b: ["x"], c: "l1\nl2\n" });
  });

  test("without strict, a duplicate key keeps the last and an anchor resolves", () => {
    expect(parseYaml("a: 1\na: 2\n")).toEqual({ a: 2 });
    expect(parseYaml("a: &x {k: 1}\nb: *x\n")).toEqual({ a: { k: 1 }, b: { k: 1 } });
    expect(parseYaml("a: 1\n---\nb: 2\n")).toEqual([{ a: 1 }, { b: 2 }]);
  });

  test("__proto__ stays data", () => {
    const value = parseYaml("__proto__: {x: 1}\na: 1\n") as Record<string, unknown>;
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});

describe("the position of a syntax error", () => {
  // Bun's own line and column are the position of the JavaScript call (measured, ADR 0015):
  // the same numbers for every input. The error here carries positions found in the text.
  test("Bun's own numbers do not depend on the input", () => {
    const seen = new Set<string>();
    for (const text of ["a: [\n", "x: 1\ny: 2\nz: [1, 2\nw: 3\n", "a: 1\nb:\n\t- x\n"]) {
      try {
        Bun.YAML.parse(text);
      } catch (error) {
        const e = error as { line: number; column: number };
        seen.add(`${e.line}:${e.column}`);
      }
    }
    expect(seen.size).toBe(1);
  });

  test("an unclosed flow sequence on line 3 is named at line 3", () => {
    const error = failure(() => parseYaml("x: 1\ny: 2\nz: [1, 2\nw: 3\n", { file: "c.yaml" }));
    expect(error.code).toBe("CONFIG_INVALID");
    expect(error.stage).toBe("config");
    expect(error.file).toBe("c.yaml");
    expect(error.line).toBe(3);
    expect(error.column).toBe(4);
    expect(error.message).toStartWith("c.yaml:3:4: ");
    expect(error).toBeInstanceOf(AgentRuntimeError);
  });

  test("a tab as indentation, an unknown alias and an unterminated quote", () => {
    expect(failure(() => parseYaml("a: 1\nb:\n\t- x\n")).line).toBe(3);
    const alias = failure(() => parseYaml("a: 1\nb: 2\nc: *nope\n"));
    expect([alias.line, alias.column]).toEqual([3, 4]);
    expect(failure(() => parseYaml("a: 'x\nb: 2\n")).line).toBe(1);
  });

  test("CRLF and a BOM give the same position as LF", () => {
    const text = "x: 1\ny: 2\nz: [1, 2\nw: 3\n";
    const lf = failure(() => parseYaml(text));
    const crlf = failure(() => parseYaml(`\ufeff${withCrlf(text)}`));
    expect([crlf.line, crlf.column]).toEqual([lf.line!, lf.column!]);
  });

  test("a file too long to probe is still an error, without a position", () => {
    const text = `${"k: 1\n".repeat(2100)}z: [1\n`;
    const error = failure(() => parseYaml(text, { file: "big.yaml" }));
    expect(error.line).toBeUndefined();
    expect(error.message).toStartWith("big.yaml: ");
  });
});

describe("strict", () => {
  const strict = (text: string) => failure(() => parseYaml(text, { strict: true, file: "s.yaml" }));

  test("a duplicate key in a block mapping, at its own line", () => {
    const error = strict("a: 1\nb:\n  c: 1\n  c: 2\n");
    expect(error.message).toBe('s.yaml:4:3: duplicate key "c" (strict)');
  });

  test("same keys in different mappings and sequence items are fine", () => {
    expect(parseYaml("a:\n  x: 1\nb:\n  x: 2\nl:\n  - x: 1\n  - x: 2\n", { strict: true })).toBeTruthy();
    expect(parseYaml("l:\n- n: 1\n  m: 2\n- n: 3\n  m: 4\nz: 1\n", { strict: true })).toEqual({
      l: [{ n: 1, m: 2 }, { n: 3, m: 4 }],
      z: 1,
    });
  });

  test("quoted and plain spellings of one key are duplicates", () => {
    expect(strict('a: 1\n"a": 2\n').message).toContain('duplicate key "a"');
    expect(strict("a: 1\n'a': 2\n").line).toBe(2);
  });

  test("a duplicate key in a flow mapping, also across lines", () => {
    expect(strict("m: {a: 1, b: 2, a: 3}\n").message).toBe('s.yaml:1:17: duplicate key "a" (strict)');
    expect(strict("m: {a: 1,\n  b: 2,\n  b: 3}\n").line).toBe(3);
    expect(parseYaml("m: {a: 1, n: {a: 2}}\n", { strict: true })).toEqual({ m: { a: 1, n: { a: 2 } } });
  });

  test("anchors, aliases, merge keys and tags", () => {
    expect(strict("a: &x 1\n").message).toBe("s.yaml:1:4: anchors are not allowed (strict)");
    expect(strict("a: &x {k: 1}\nb:\n  <<: *x\n").line).toBe(1);
    expect(strict("a: !!str 5\n").message).toBe("s.yaml:1:4: tags are not allowed (strict)");
    expect(strict("l:\n  - &y 1\n").line).toBe(2);
    expect(strict("m: [a, &z b]\n").message).toContain("anchors");
    expect(strict("m: {a: !t b}\n").message).toContain("tags");
  });

  test("an alias is named as an alias", () => {
    expect(strict("a: &x 1\nb: *x\n").message).toContain("anchors are not allowed");
    expect(failure(() => parseYaml("a: 1\nb: &x 2\nc: *x\n", { strict: { anchors: true } })).line).toBe(2);
    expect(strict("a: [&x 1]\n").line).toBe(1);
  });

  test("more than one document", () => {
    expect(strict("a: 1\n---\nb: 2\n").message).toBe("s.yaml:2:1: more than one document (strict)");
    expect(strict("---\na: 1\n---\nb: 2\n").line).toBe(3);
    expect(strict("a: 1\n...\nb: 2\n").line).toBe(3);
    expect(parseYaml("---\na: 1\n", { strict: true })).toEqual({ a: 1 });
    expect(parseYaml("%YAML 1.2\n---\na: 1\n...\n", { strict: true })).toEqual({ a: 1 });
  });

  test("an explicit key", () => {
    expect(strict("? a\n: 1\n").message).toContain("explicit keys");
  });

  test("what looks like a rule inside a scalar is not one", () => {
    const text = [
      "a: |",
      "  b: 1",
      "  &x not an anchor",
      "  ---",
      "c: >",
      "  *star",
      "d: 'e: 1 &f'",
      'g: "h: 2 !!str"',
      "i: plain # j: 3 &k",
      "l: folded",
      "  *text is the same scalar",
      "m: http://x/?a=1&b=2",
      "n: https://example.org/a!b",
      "",
    ].join("\n");
    expect(parseYaml(text, { strict: true })).toMatchObject({ d: "e: 1 &f", i: "plain" });
  });

  test("the rules are chosen one by one", () => {
    expect(parseYaml("a: 1\na: 2\n", { strict: { anchors: true } })).toEqual({ a: 2 });
    expect(parseYaml("a: &x 1\nb: *x\n", { strict: { duplicateKeys: true } })).toEqual({ a: 1, b: 1 });
    expect(parseYaml("a: 1\n---\nb: 2\n", { strict: { duplicateKeys: true } })).toEqual([{ a: 1 }, { b: 2 }]);
    expect(failure(() => parseYaml("a: 1\na: 2\n", { strict: { duplicateKeys: true } })).line).toBe(2);
    expect(parseYaml("a: 1\na: 2\n", { strict: false })).toEqual({ a: 2 });
  });

  test("strict positions are the same under CRLF and a BOM", () => {
    const text = "a: 1\nb:\n  c: 1\n  c: 2\n";
    const error = failure(() => parseYaml(`\ufeff${withCrlf(text)}`, { strict: true }));
    expect([error.line, error.column]).toEqual([4, 3]);
  });

  test("a clean document passes", () => {
    const text = "name: x\nversion: 1\nrequires:\n  bun: \">=1.4\"\nlist:\n  - a\n  - b: 1\n    c: 2\n";
    expect(parseYaml(text, { strict: true })).toEqual(parseYaml(text));
  });
});

describe("readYamlFile", () => {
  test("reads LF, CRLF and BOM files alike and names the file in an error", () => {
    const dir = yamlDir();
    const text = "a: 1\nb: [1, 2\nc: 3\n";
    const good = "a: 1\nb:\n  - 2\n";
    const variants: [string, YamlFixtureOptions][] = [["lf.yaml", {}], ["crlf.yaml", { eol: "crlf" }], ["bom.yaml", { eol: "crlf", bom: true }]];
    for (const [name, options] of variants) {
      expect(readYamlFile(writeYaml(dir, name, good, options))).toEqual({ a: 1, b: [2] });
      const path = writeYaml(dir, `bad-${name}`, text, options);
      const error = failure(() => readYamlFile(path));
      expect(error.file).toBe(path);
      expect(error.line).toBe(2);
      expect(error.message).toStartWith(`${path}:2:`);
    }
  });

  test("a path with spaces and a non-ASCII name", () => {
    const dir = yamlDir();
    expect(readYamlFile(writeYaml(dir, "mein config ü.yaml", "a: 1\n"))).toEqual({ a: 1 });
  });

  test("strict applies to a file", () => {
    const dir = yamlDir();
    const path = writeYaml(dir, "d.yaml", "a: 1\na: 2\n", { eol: "crlf" });
    expect(failure(() => readYamlFile(path, { strict: true })).message).toBe(`${path}:2:1: duplicate key "a" (strict)`);
  });

  test("a missing file and bytes that are not UTF-8 are CONFIG_UNREADABLE", () => {
    const dir = yamlDir();
    const missing = join(dir, "nope.yaml");
    const none = failure(() => readYamlFile(missing));
    expect(none.code).toBe("CONFIG_UNREADABLE");
    expect(none.file).toBe(missing);
    expect(none.message).toContain("ENOENT");
    const bin = join(dir, "latin1.yaml");
    writeFileSync(bin, Buffer.from([0x61, 0x3a, 0x20, 0xe9, 0x0a]));
    expect(failure(() => readYamlFile(bin)).code).toBe("CONFIG_UNREADABLE");
    expect(failure(() => readYamlFile(dir)).code).toBe("CONFIG_UNREADABLE");
  });
});

describe("stringifyYaml", () => {
  test("round-trips with a final newline", () => {
    const value = { a: 1, b: ["x", { c: null }], d: "multi\nline" };
    const text = stringifyYaml(value);
    expect(text.endsWith("\n")).toBe(true);
    expect(parseYaml(text)).toEqual(value);
    expect(stringifyYaml({ a: [1] }, { indent: 4 })).toBe("a:\n    - 1\n");
  });
});
