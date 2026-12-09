// k78: writes argv[2] bytes of deterministic text through writeOutput's default writer (the
// real stdout), argv[3] times (default 1). Chunk i is made by chunk(), below; output-file.test.ts imports it.
import { writeOutput } from "../../src/output.js";

export function chunk(size: number, index: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i % 64 === 63 ? 10 : 97 + ((i + index) % 26);
  return bytes;
}

if (import.meta.main) {
  const size = Number(process.argv[2]);
  const times = Number(process.argv[3] ?? "1");
  for (let n = 0; n < times; n++) await writeOutput(chunk(size, n));
}
