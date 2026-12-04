// restoreUserEnv (ADR 0014): the user's environment as the starter saved it.
import { describe, expect, test } from "bun:test";
import { restoreUserEnv } from "../src/index.js";

describe("restoreUserEnv", () => {
  test("restores the saved values, drops the copies and the marker, keeps the rest", () => {
    const env = {
      PATH: "/usr/bin",
      GETTY_BUN_ENV_SAVED: "1",
      GETTY_BUN_ORIG_BUN_OPTIONS: "--preload=/x.ts",
      GETTY_BUN_ORIG_NODE_PATH: "/np",
      GETTY_BUN_ORIG_BUN_RUNTIME_TRANSPILER_CACHE_PATH: "/cache",
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    };
    expect(restoreUserEnv(env)).toEqual({
      PATH: "/usr/bin",
      BUN_OPTIONS: "--preload=/x.ts",
      NODE_PATH: "/np",
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: "/cache",
    });
  });

  test("a variable the user had not set is not set afterwards, the starter's 0 included", () => {
    const env = { GETTY_BUN_ENV_SAVED: "1", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", BUN_OPTIONS: "stale" };
    expect(restoreUserEnv(env)).toEqual({});
  });

  test("an empty saved value comes back empty", () => {
    expect(restoreUserEnv({ GETTY_BUN_ENV_SAVED: "1", GETTY_BUN_ORIG_NODE_PATH: "" })).toEqual({ NODE_PATH: "" });
  });

  test("without the marker the environment is copied unchanged", () => {
    const env = { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", GETTY_BUN_ORIG_BUN_OPTIONS: "x", A: undefined, B: "b" };
    const out = restoreUserEnv(env);
    expect(out).toEqual({ BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", GETTY_BUN_ORIG_BUN_OPTIONS: "x", B: "b" });
    expect(out).not.toBe(env);
  });

  test("does not change its argument", () => {
    const env = Object.freeze({ GETTY_BUN_ENV_SAVED: "1", GETTY_BUN_ORIG_BUN_OPTIONS: "x" });
    restoreUserEnv(env);
    expect(env).toEqual({ GETTY_BUN_ENV_SAVED: "1", GETTY_BUN_ORIG_BUN_OPTIONS: "x" });
  });
});
