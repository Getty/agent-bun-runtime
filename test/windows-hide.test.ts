// k109: the SDK's own child processes must not open a console window on Windows (ADR 0017).
// Each test reads the options that reach Bun.spawn / Bun.spawnSync; it does not show that
// Windows opens no window.
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { checkRequirements } from "../src/config.js";
import { bunRunner } from "../src/upgrade-cli.js";

afterEach(() => {
  mock.restore();
});

describe("windowsHide on the SDK's spawns", () => {
  test("the upgrade runner starts its child with windowsHide", async () => {
    const spawn = spyOn(Bun, "spawn"); // calls through: the harness Bun really runs
    const result = await bunRunner(process.execPath, ["--version"]);
    expect(result).toEqual({ code: 0, out: expect.stringContaining(Bun.version) });
    expect(spawn).toHaveBeenCalledTimes(1);
    const [, options] = spawn.mock.calls[0] as unknown as [string[], { windowsHide?: boolean }];
    expect(options.windowsHide).toBe(true);
  });

  test("a tool version probe of checkRequirements starts with windowsHide", () => {
    const spawnSync = spyOn(Bun, "spawnSync"); // calls through
    // A minimal env: a failing matcher prints the call, and the real environment holds secrets.
    const env = { SystemRoot: process.env.SystemRoot };
    const findings = checkRequirements({ tools: { bun: ">=1.0.0" } }, { env, which: () => process.execPath });
    expect(findings).toEqual([{ name: "tool:bun", status: "ok", detail: `${Bun.version} satisfies >=1.0.0` }]);
    expect(spawnSync).toHaveBeenCalledTimes(1);
    const [, options] = spawnSync.mock.calls[0] as unknown as [string[], { windowsHide?: boolean }];
    expect(options.windowsHide).toBe(true);
  });

  test("killTree starts taskkill with windowsHide", async () => {
    // run.ts reads process.platform once, at import. A second module instance (the query)
    // imported as win32 takes the taskkill path on every OS. spawnSync is replaced and the
    // process is a fake: nothing is started or killed.
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const specifier = "../src/testing/run.js?as-win32";
    let killTree: typeof import("../src/testing/run.js").killTree;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      ({ killTree } = await import(specifier));
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    const spawnSync = spyOn(Bun, "spawnSync").mockImplementation((() => ({ exitCode: 0 })) as never);
    spyOn(console, "warn").mockImplementation(() => {});

    killTree({ pid: 4242, kill: () => {}, exitCode: null, signalCode: null });

    expect(spawnSync).toHaveBeenCalledTimes(1);
    const [options] = spawnSync.mock.calls[0] as unknown as [{ cmd: string[]; windowsHide?: boolean }];
    expect(options.cmd[0]).toEndWith("taskkill.exe");
    expect(options.windowsHide).toBe(true);
  });
});
