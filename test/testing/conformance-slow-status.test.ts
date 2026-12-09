// k87: a conformance run through the starter must survive a slow `status`. The suite's
// `beforeAll` calls `readySlot`, which runs `status`; on a cold Windows runner `status`
// compiles with Add-Type and took more than 5 s, the default hook timeout of `bun test`.
// Here a plugin root holds copies of the starters, the one that answers `status` sleeping
// before it (the .ps1 on Windows, where the sh starter forwards to it, and for the
// powershell/pwsh kinds; else the .sh), and a child `bun test` runs the suite over it, with
// the starter kind of this run. Evidence: executed on sh on Linux; the ps1 paths only where
// the CI Windows legs and the Windows reviewer run them.
import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { starterKind } from "../../src/testing/index.js";

const REPO = join(import.meta.dir, "..", "..");
const HOOK = join(REPO, "test", "fixtures", "testing", "hook.ts");
const DELAY_S = 6; // just over the 5 s default hook timeout

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

test(`a status that takes ${DELAY_S} s does not fail the suite's beforeAll (hook timeout)`, async () => {
  const dir = await mkdtemp(join(tmpdir(), "abr-k87-"));
  dirs.push(dir);
  const root = join(dir, "plugin");
  await mkdir(join(root, "bootstrap"), { recursive: true });
  // The real starters; the pin blocks stay whole, the delay goes in front of the code.
  const kind = starterKind();
  const patchPs1 = kind !== "sh" || process.platform === "win32";
  const sh = await readFile(join(REPO, "bootstrap", "getty-bun.sh"), "utf8");
  const ps1 = await readFile(join(REPO, "bootstrap", "getty-bun.ps1"), "utf8");
  const nl = sh.indexOf("\n") + 1;
  const slowSh = `${sh.slice(0, nl)}if [ "\${1-}" = status ]; then sleep ${DELAY_S}; fi\n${sh.slice(nl)}`;
  const mark = "$ErrorActionPreference = 'Stop'\n";
  expect(ps1).toContain(mark);
  const slowPs1 = ps1.replace(mark, () => `if ($args.Count -gt 0 -and $args[0] -ceq 'status') { Start-Sleep -Seconds ${DELAY_S} }\n${mark}`);
  await writeFile(join(root, "bootstrap", "getty-bun.sh"), patchPs1 ? sh : slowSh);
  await writeFile(join(root, "bootstrap", "getty-bun.ps1"), patchPs1 ? slowPs1 : ps1);
  await chmod(join(root, "bootstrap", "getty-bun.sh"), 0o755);
  const entry = join(root, "hook.ts");
  await writeFile(entry, `await import(${JSON.stringify(HOOK)});\n`);
  const file = join(dir, "slow.test.ts");
  await writeFile(
    file,
    `import { conformance } from ${JSON.stringify(join(REPO, "src/testing/index.js"))};
conformance({ name: "slow status", host: "claude-code", events: ["SessionStart"], entry: ${JSON.stringify(entry)}, via: "starter", root: ${JSON.stringify(root)}, onFailure: "silent", maxInputBytes: () => 64 * 1024 });
`,
  );
  const proc = Bun.spawn({
    cmd: [process.execPath, "test", file],
    cwd: dir,
    env: { ...process.env, NODE_ENV: "test", GETTY_BUN_TEST_STARTER: kind },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  const text = out + err;
  expect(text).not.toMatch(/hook timed out|timed out after/);
  expect(text).toMatch(/\b[1-9]\d* pass\b/);
  expect(text).toMatch(/\b0 fail\b/);
  expect(code).toBe(0);
}, 90_000);
