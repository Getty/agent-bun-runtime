import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the ./config export", () => {
  test("package.json exports it, with types", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    expect(pkg.exports["./config"]).toEqual({ types: "./dist/config.d.ts", default: "./dist/config.js" });
    expect(pkg.dependencies).toBeUndefined();
  });

  test("a consumer bundle of it has no kit, no bun:test and no dependency, and keeps its API", async () => {
    const out = mkdtempSync(join(tmpdir(), "abr-cfgbundle-"));
    dirs.push(out);
    const result = await Bun.build({ entrypoints: [join(ROOT, "src", "config.ts")], target: "bun", outdir: out });
    expect(result.success).toBe(true);
    const text = await result.outputs[0]!.text();
    expect(text).not.toContain("bun:test");
    expect(text).not.toContain("conformance");
    expect(text).toContain("Bun.YAML.parse");
    const loaded = (await import(join(out, "config.js"))) as Record<string, unknown>;
    expect(Object.keys(loaded).sort()).toEqual(
      ["CONTRACT_VERSION", "ConfigError", "checkRequirements", "formatFindings", "parseRequirements", "parseYaml", "readYamlFile", "requirementsMet", "requirementsOf", "stringifyYaml"].sort(),
    );
  });

  test("the root export does not pull the config module into a hook bundle", async () => {
    const out = mkdtempSync(join(tmpdir(), "abr-cfgbundle-"));
    dirs.push(out);
    const result = await Bun.build({ entrypoints: [join(ROOT, "src", "index.ts")], target: "bun", outdir: out });
    const text = await result.outputs[0]!.text();
    expect(text).not.toContain("YAML.parse");
    expect(text).not.toContain("checkRequirements");
  });
});
