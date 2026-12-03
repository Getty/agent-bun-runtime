// The skilletor source examples in the shipped docs point at the release they ship with:
// a consumer that copies "ref" installs the template and the SDK pin of that very tag.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const VERSION: string = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

const FILES = [
  "skills/getty-bun-install/SKILL.md",
  "skills/getty-bun-integration/references/contract.md",
  "README.md",
];

describe("source refs in the shipped docs", () => {
  for (const file of FILES) {
    test(`${file}: every "ref" names the release tag v${VERSION}`, () => {
      const refs = [...readFileSync(join(ROOT, file), "utf8").matchAll(/"ref":\s*"([^"]*)"/g)].map((m) => m[1]);
      expect(refs.length).toBeGreaterThan(0);
      for (const ref of refs) expect(ref).toBe(`v${VERSION}`);
    });
  }
});
