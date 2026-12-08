// k78: main() fails in the handler with a message of argv[2] bytes, so its one stderr line goes
// through main()'s default stderr writer (the real stderr). Exit code 1. Not a host artifact.
import { codex } from "../../src/codex.js";
import { main } from "../../src/index.js";

export function message(size: number): string {
  return "e".repeat(size);
}

if (import.meta.main) {
  const size = Number(process.argv[2]);
  const input = JSON.stringify({ session_id: "s1", cwd: "/project", hook_event_name: "SessionStart", source: "startup" });
  process.exit(
    await main({
      codec: codex,
      stdin: new Response(input).body as ReadableStream<Uint8Array>,
      handler: () => {
        throw new Error(message(size));
      },
    }),
  );
}
