import { writeSync } from "node:fs";

/** Receives the bytes of one write; its result is awaited. */
export type OutputWriter = (bytes: Uint8Array) => unknown;

/**
 * Writes every byte to `fd`, in order, once, through write(2) at the descriptor's own
 * position, so `>>` appends and a pipe or tty gets a plain stream. Not Bun.write: on a file
 * opened for append it writes at a block offset and pads with NUL (card k78). A partial
 * write continues at the next byte. EAGAIN, from a non-blocking pipe that is full, waits
 * 1 ms, doubling up to 50 ms, and retries until the reader drains it: like Bun.write
 * before, a slow reader delays the exit, it loses no byte.
 *
 * Executed on Linux x64, harness Bun 1.4.5: Bun.write with `>>` and >= 4 KB came out
 * NUL-padded (13 bytes plus 4 KB gave 8192 bytes, 4083 NUL; stderr too); writeFd on an
 * O_NONBLOCK pipe with a late reader: 4,000,000 bytes, same md5, exit 0, via the retry.
 * Executed on Windows 11 build 26300, Bun 1.4.5 windows-x64-baseline: `>>`, `>` and `2>>`
 * with 64 KB exact through Git Bash and cmd, a 4 MB pipe with a slow reader exact;
 * Bun.write was not corrupt there, and the backoff never ran (Windows pipes block).
 */
export async function writeFd(fd: number, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  let wait = 1;
  while (offset < bytes.byteLength) {
    let written = 0;
    try {
      written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EAGAIN") throw error;
    }
    if (written > 0) {
      offset += written;
      wait = 1;
    } else {
      await Bun.sleep(wait);
      wait = Math.min(wait * 2, 50);
    }
  }
}

/** The real stdout (fd 1), through writeFd. */
export async function writeStdout(bytes: Uint8Array): Promise<void> {
  await writeFd(1, bytes);
}

/**
 * The one place hook stdout is written. Empty output writes nothing: Bun 1.4.5 on Windows
 * rejects an empty Bun.write to a stdout pipe with EINVAL (ftruncate) (executed, CI
 * 45572032454 and 45579886904; card k11; the exit 9 in those runs is the phase 1
 * fixture's own `process.exit(9)` in its catch, not Bun's).
 */
export async function writeOutput(output: Uint8Array, write: OutputWriter = writeStdout): Promise<void> {
  if (output.byteLength === 0) return;
  await write(output);
}
