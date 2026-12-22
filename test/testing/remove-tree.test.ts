// k118: removeTree of the test kit retries itself, because Bun 1.4.5 ignores `maxRetries` and
// `retryDelay` of fs.rm (k117), and one cleanupAll waits for held trees no longer than a
// consumer's hook can afford (bun test gives a hook 5 s). The remove and sleep functions are
// injected: no real waiting, no held file, so this runs on every OS. It proves the loop and the
// shared budget, not that Windows reports a held file with one of these codes.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupAll, removeTree, track, trackTree } from "../../src/testing/env.js";

const HOOK_LIMIT_MS = 5000;
const WAIT_MS = 2000; // what removeTree and cleanupAll promise to wait at most

const made: string[] = [];
let warnings: string[] = [];
let warn: ReturnType<typeof spyOn<Console, "warn">> | undefined;

beforeEach(async () => {
  await cleanupAll(); // the list is module-wide: start from an empty one
  warnings = [];
  warn = spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  });
});
afterEach(async () => {
  try {
    await cleanupAll();
  } finally {
    warn?.mockRestore();
    while (made.length) rmSync(made.pop()!, { recursive: true, force: true });
  }
});

function tree(): string {
  const d = mkdtempSync(join(tmpdir(), "abr-rmtest-"));
  made.push(d);
  mkdirSync(join(d, "inner"));
  writeFileSync(join(d, "inner", "held.exe"), "x");
  return d;
}

const failure = (code: string) => Object.assign(new Error(`${code}: simulated`), { code });
const sum = (ms: number[]) => ms.reduce((a, b) => a + b, 0);

/** a remove function that fails `times` times with `code`, then removes for real */
function flaky(code: string, times = Number.POSITIVE_INFINITY) {
  const calls: string[] = [];
  const waits: number[] = [];
  return {
    calls,
    waits,
    remove: async (p: string) => {
      calls.push(p);
      // a broken bound must fail the test, not hang it: the injected sleep does not wait
      if (calls.length > 1000) throw new Error("the retries are not bounded");
      if (calls.length <= times) throw failure(code);
      rmSync(p, { recursive: true, force: true });
    },
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
}

const rejection = (p: Promise<unknown>): Promise<any> => p.then(() => null, (e) => e);

describe("removeTree (k118)", () => {
  for (const code of ["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]) {
    test(`${code} is retried until the removal works`, async () => {
      const d = tree();
      const f = flaky(code, 3);
      await removeTree(d, f);
      expect(existsSync(d)).toBe(false);
      expect(f.calls).toEqual([d, d, d, d]);
      expect(f.waits).toEqual([100, 200, 300]);
    });
  }

  test("another error code is thrown at once, unchanged", async () => {
    const d = tree();
    const f = flaky("ENOSPC");
    const error = await rejection(removeTree(d, f));
    expect(error?.message).toBe("ENOSPC: simulated");
    expect(f.calls).toHaveLength(1);
    expect(f.waits).toEqual([]);
  });

  test("an error without a code is thrown at once", async () => {
    const d = tree();
    const boom = new Error("no code");
    let calls = 0;
    const waits: number[] = [];
    const error = await rejection(
      removeTree(d, {
        remove: async () => {
          calls++;
          throw boom;
        },
        sleep: async (ms) => void waits.push(ms),
      }),
    );
    expect(error).toBe(boom);
    expect(calls).toBe(1);
    expect(waits).toEqual([]);
  });

  test("a permanently held tree fails after a bounded wait, naming path, code and what is left", async () => {
    const d = tree();
    const f = flaky("EBUSY");
    const error = await rejection(removeTree(d, f));
    expect(error, "the failure was swallowed").not.toBeNull();
    expect(error.code).toBe("EBUSY");
    expect(error.message).toContain(d);
    expect(error.message).toContain("EBUSY: simulated");
    expect(error.message).toContain(join("inner", "held.exe"));
    expect(sum(f.waits), "waits too short to outlast a just-exited .exe").toBeGreaterThanOrEqual(1000);
    expect(sum(f.waits)).toBeLessThanOrEqual(WAIT_MS);
    expect(f.calls).toHaveLength(f.waits.length + 1);
  });

  test("without injection it removes a real tree, and a missing path is no error", async () => {
    const d = tree();
    await removeTree(d);
    expect(existsSync(d)).toBe(false);
    await removeTree(d);
  });
});

describe("cleanupAll and held trees (k118)", () => {
  test("all held trees of one cleanupAll share the wait budget; each is attempted and warned about", async () => {
    const dirs = [tree(), tree(), tree(), tree()];
    const f = flaky("EBUSY");
    for (const d of dirs) trackTree(d, f);

    await cleanupAll();

    expect(sum(f.waits), "no retry at all").toBeGreaterThan(0);
    expect(sum(f.waits)).toBeLessThanOrEqual(WAIT_MS);
    expect(sum(f.waits)).toBeLessThan(HOOK_LIMIT_MS);
    for (const d of dirs) {
      expect(f.calls).toContain(d);
      expect(warnings.filter((w) => w.includes(d))).toHaveLength(1);
    }
    expect(warnings).toHaveLength(dirs.length);
    // once the budget is used up, a later tree still gets exactly one attempt (last in, first out)
    for (const d of dirs.slice(0, -1)) expect(f.calls.filter((c) => c === d)).toHaveLength(1);
  });

  test("the next cleanupAll starts with a fresh budget", async () => {
    const first = flaky("EBUSY");
    trackTree(tree(), first);
    await cleanupAll();

    const second = flaky("EBUSY");
    trackTree(tree(), second);
    await cleanupAll();

    expect(second.waits.length).toBeGreaterThan(0);
    expect(second.waits).toEqual(first.waits);
    expect(warnings).toHaveLength(2);
  });

  test("a tree held for a moment is removed without a warning", async () => {
    const d = tree();
    const f = flaky("EPERM", 2);
    trackTree(d, f);
    await cleanupAll();
    expect(existsSync(d)).toBe(false);
    expect(warnings).toEqual([]);
  });

  test("without injection trackTree removes the tree at cleanupAll", async () => {
    const d = tree();
    trackTree(d);
    expect(existsSync(d)).toBe(true);
    await cleanupAll();
    expect(existsSync(d)).toBe(false);
    expect(warnings).toEqual([]);
  });

  test("a function passed to track() still gets no arguments", async () => {
    const seen: unknown[][] = [];
    track((...args: unknown[]) => void seen.push(args));
    await cleanupAll();
    expect(seen).toEqual([[]]);
  });
});
