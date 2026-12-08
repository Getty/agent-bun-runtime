// The kit stays out of the hook path, checked on the sources every run (the packed-bundle check
// is test/gate/testing-isolation.test.ts): no module outside src/testing imports it, and of
// src/testing only conformance.ts imports bun:test.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const SRC = join(import.meta.dir, "..", "..", "src");
const read = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => [f, readFileSync(join(dir, f), "utf8")] as const);
const imports = (text: string) => [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm)].map((m) => m[1] ?? m[2]!);

describe("the kit and the hook path", () => {
  test("no module outside src/testing imports from it", () => {
    for (const [file, text] of read(SRC)) {
      for (const specifier of imports(text)) expect([file, specifier.includes("testing")]).toEqual([file, false]);
    }
  });

  test("of src/testing only conformance.ts imports bun:test, and nothing there reaches outside src for a runtime import", () => {
    const withBunTest = read(join(SRC, "testing")).filter(([, text]) => imports(text).includes("bun:test")).map(([file]) => file);
    expect(withBunTest).toEqual(["conformance.ts"]);
    for (const [file, text] of read(join(SRC, "testing"))) {
      for (const specifier of imports(text)) {
        if (specifier.startsWith(".")) {
          const target = resolve(SRC, "testing", specifier);
          expect([file, target === SRC || target.startsWith(SRC + sep)]).toEqual([file, true]);
        } else expect([file, /^(node:|bun:)/.test(specifier)]).toEqual([file, true]); // no package dependency
      }
    }
  });

  test("package.json: ./testing is exported, files is dist plus the two SDK docs, sideEffects is false", () => {
    const pkg = JSON.parse(readFileSync(join(SRC, "..", "package.json"), "utf8"));
    expect(pkg.exports["./testing"]).toEqual({ types: "./dist/testing/index.d.ts", default: "./dist/testing/index.js" });
    expect(pkg.files).toEqual(["dist", "docs/sdk.md", "docs/upgrade.md"]);
    expect(pkg.sideEffects).toBe(false);
    expect(pkg.dependencies).toBeUndefined();
  });
});
