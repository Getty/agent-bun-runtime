// k78: the real stdout redirected into a FILE. Bun.write(Bun.stdout, ...) is reported to
// corrupt output over about 1-4 KB there (">>": NUL bytes in front; ">": overwrites). Each row
// runs test/fixtures/write-output-sized.ts (writeOutput's default writer, the path main() uses)
// in a child of the harness Bun under `sh -c 'exec ... > file'`, and compares the file
// byte for byte. The stderr rows do the same for main()'s one error line (fixtures/
// main-error-sized.ts, `2>` and `2>>`). The pipe rows are the control. This proves the host's stdout path, not a codec.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { message } from "./fixtures/main-error-sized.js";
import { chunk } from "./fixtures/write-output-sized.js";

const PREFIX = new TextEncoder().encode("known prefix\n");
const SCRIPT = join(import.meta.dir, "fixtures", "write-output-sized.ts");
const ERR_SCRIPT = join(import.meta.dir, "fixtures", "main-error-sized.ts");
const CASES: Array<[string, number, number]> = [
  ["1 KB", 1024, 1],
  ["4 KB", 4096, 1],
  ["64 KB", 65536, 1],
  ["3 writes of 4 KB", 4096, 3],
  ["5 writes of 1 KB", 1024, 5],
];

let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "abr-k78-"));
});
afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

function expected(size: number, times: number, prefix: Uint8Array = new Uint8Array()): Uint8Array {
  const out = new Uint8Array(prefix.length + size * times);
  out.set(prefix, 0);
  for (let n = 0; n < times; n++) out.set(chunk(size, n), prefix.length + n * size);
  return out;
}

// What went wrong, in numbers, so a red row says how.
function describeDiff(actual: Uint8Array, want: Uint8Array): string {
  const nuls = actual.reduce((n, b) => n + (b === 0 ? 1 : 0), 0);
  return `length ${actual.length} (want ${want.length}), NUL bytes ${nuls}`;
}

async function run(size: number, times: number, redirect: ">" | ">>", target: string): Promise<number> {
  const proc = Bun.spawn({
    cmd: ["sh", "-c", `exec "$0" "$1" "$2" "$3" ${redirect} "$4"`, process.execPath, SCRIPT, String(size), String(times), target],
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    env: { ...process.env, HOME: dir, GETTY_HOME: dir },
  });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`child exit ${code}: ${await new Response(proc.stderr).text()}`);
  return code;
}

describe("stdout redirected into a file", () => {
  for (const [label, size, times] of CASES) {
    test(`> fresh file, ${label}: exact bytes`, async () => {
      const file = join(dir, `fresh-${size}-${times}`);
      await run(size, times, ">", file);
      const actual = new Uint8Array(await readFile(file));
      const want = expected(size, times);
      expect(describeDiff(actual, want)).toBe(describeDiff(want, want));
      expect(Buffer.compare(actual, want)).toBe(0);
    });

    test(`>> onto a known prefix, ${label}: prefix kept, exact bytes`, async () => {
      const file = join(dir, `append-${size}-${times}`);
      await writeFile(file, PREFIX);
      await run(size, times, ">>", file);
      const actual = new Uint8Array(await readFile(file));
      const want = expected(size, times, PREFIX);
      expect(describeDiff(actual, want)).toBe(describeDiff(want, want));
      expect(Buffer.compare(actual, want)).toBe(0);
    });

    test(`pipe control, ${label}: exact bytes`, async () => {
      const proc = Bun.spawn({
        cmd: [process.execPath, SCRIPT, String(size), String(times)],
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, HOME: dir, GETTY_HOME: dir },
      });
      const actual = new Uint8Array(await new Response(proc.stdout).arrayBuffer());
      expect(await proc.exited).toBe(0);
      expect(Buffer.compare(actual, expected(size, times))).toBe(0);
    });
  }
});

// main()'s default stderr writer: one line, so the size alone varies.
const ERR_SIZES: Array<[string, number]> = [
  ["1 KB", 1024],
  ["4 KB", 4096],
  ["64 KB", 65536],
];

function errLine(size: number): Uint8Array {
  return new TextEncoder().encode(`agent-bun-runtime: HANDLER_FAILED: ${message(size)}\n`);
}

async function runErr(size: number, redirect: "2>" | "2>>", target: string): Promise<void> {
  const proc = Bun.spawn({
    cmd: ["sh", "-c", `exec "$0" "$1" "$2" ${redirect} "$3"`, process.execPath, ERR_SCRIPT, String(size), target],
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, HOME: dir, GETTY_HOME: dir },
  });
  const out = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(1);
  expect(out).toBe("");
}

describe("main()'s stderr line redirected into a file", () => {
  for (const [label, size] of ERR_SIZES) {
    test(`2> fresh file, ${label}: exact bytes`, async () => {
      const file = join(dir, `err-fresh-${size}`);
      await runErr(size, "2>", file);
      const actual = new Uint8Array(await readFile(file));
      const want = errLine(size);
      expect(describeDiff(actual, want)).toBe(describeDiff(want, want));
      expect(Buffer.compare(actual, want)).toBe(0);
    });

    test(`2>> onto a known prefix, ${label}: prefix kept, exact bytes`, async () => {
      const file = join(dir, `err-append-${size}`);
      await writeFile(file, PREFIX);
      await runErr(size, "2>>", file);
      const actual = new Uint8Array(await readFile(file));
      const want = new Uint8Array([...PREFIX, ...errLine(size)]);
      expect(describeDiff(actual, want)).toBe(describeDiff(want, want));
      expect(Buffer.compare(actual, want)).toBe(0);
    });
  }
});
