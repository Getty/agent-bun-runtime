// k117: the removal the suite cleans up with. Bun 1.4.5 parses `maxRetries` and `retryDelay` of
// fs.rm and never reads them (source-checked: src/runtime/node/node_fs.rs, `rm`; executed on
// Linux: an EBUSY tree fails after a few ms where Node 24 takes seconds), so on Windows a file
// held for a moment (a just-exited .exe, a scanner) left its sandbox behind. lib/remove-tree.ts
// retries itself. The remove and sleep functions are injected, so this runs on every OS.
//
// This file does not import lib/harness: it makes no sandbox.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTree } from "./lib/remove-tree";

const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
});
function tree(): string {
  const d = mkdtempSync(join(tmpdir(), "getty-bun-rmtest-"));
  made.push(d);
  mkdirSync(join(d, "inner"));
  writeFileSync(join(d, "inner", "held.exe"), "x");
  return d;
}

const failure = (code: string) => Object.assign(new Error(`${code}: simulated`), { code });

/** a remove function that fails `times` times with `code`, then removes for real */
function flaky(code: string, times: number) {
  const calls: string[] = [];
  const delays: number[] = [];
  return {
    calls,
    delays,
    remove: async (p: string) => {
      calls.push(p);
      if (calls.length <= times) throw failure(code);
      rmSync(p, { recursive: true, force: true });
    },
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

describe("removeTree (k117)", () => {
  for (const code of ["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]) {
    test(`${code} is retried, with a growing delay, until the removal works`, async () => {
      const d = tree();
      const f = flaky(code, 3);
      await removeTree(d, f);
      expect(existsSync(d)).toBe(false);
      expect(f.calls).toEqual([d, d, d, d]);
      expect(f.delays).toHaveLength(3);
      expect(f.delays.every((ms, i) => ms > 0 && (i === 0 || ms >= f.delays[i - 1]!)), `delays ${f.delays}`).toBe(true);
    });
  }

  test("a removal that never works fails after a bounded number of attempts, naming path, error and what is left", async () => {
    const d = tree();
    const f = flaky("EBUSY", Number.POSITIVE_INFINITY);
    const error: any = await removeTree(d, f).then(() => null, (e) => e);
    expect(error, "the failure was swallowed").not.toBeNull();
    expect(error.code).toBe("EBUSY");
    expect(error.message).toContain(d);
    expect(error.message).toContain("EBUSY: simulated");
    expect(error.message).toContain(join("inner", "held.exe"));
    expect(f.calls.length).toBeGreaterThan(5);
    expect(f.calls.length).toBeLessThan(50);
    const total = f.delays.reduce((a, b) => a + b, 0);
    expect(total, "waits too short to outlast a scanner").toBeGreaterThanOrEqual(10_000);
    expect(total, "waits are not bounded").toBeLessThanOrEqual(60_000);
  });

  test("another error is not retried", async () => {
    const d = tree();
    const f = flaky("ENOSPC", Number.POSITIVE_INFINITY);
    await expect(removeTree(d, f)).rejects.toThrow("ENOSPC: simulated");
    expect(f.calls).toHaveLength(1);
    expect(f.delays).toEqual([]);
  });

  test("without injection it removes a real tree, and a missing path is no error", async () => {
    const d = tree();
    await removeTree(d);
    expect(existsSync(d)).toBe(false);
    await removeTree(d);
  });
});
