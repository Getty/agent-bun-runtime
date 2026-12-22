// The conformance suite: one set of hook scenarios every consumer runs against its own entry,
// so that "this hook answers this event as the host requires" means the same for all of them.
// This is the one file of the kit that imports `bun:test`: it registers describe/test, so call
// `conformance()` at the top level of a test file. Nothing outside a test file may import it
// through a hook entry (the isolation test in test/gate/ holds that).
//
// Two modes, a consumer may use both:
//
// - process mode (`entry`): the bundled artifact (`dist/hook.js`) as a real process with host
//   input on stdin, directly under the running Bun or through `getty-bun.sh run`. Observable:
//   the answer to a valid event, input errors, an oversized input, stdin left open. Not
//   observable: a deny, a handler error, a blank effect (the bundle carries its handler).
// - in-process mode (`options`): the consumer's `options(argv)` (the `MainOptions` its entry
//   passes to `main()`, kept apart from the start) with the handler replaced, driving `main()`
//   with injected stdin, stdout, stderr. Observable: every effect, a throwing handler, a
//   refused effect.
//
// A test here proves the codec and the hook's wiring, not the host (a mocked stdin/stdout
// test is not a host record). The CRLF scenario needs Windows and is skipped elsewhere, with
// its reason in the test name and on the console.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { isAbsolute } from "node:path";
import { DEFAULT_MAX_INPUT_BYTES } from "../input.js";
import { main, type FailurePolicy, type MainOptions } from "../main.js";
import { removeTree } from "./env.js";
import { eventRule, expectHookFailure, expectHostOutput, hostEvents, hostInput, type Host } from "./host.js";
import { run, type RunResult } from "./run.js";
import { createSandbox, type Sandbox } from "./sandbox.js";
import { entryForStarter, readySlot, starter } from "./starter.js";

export interface ConformanceEntry {
  /** The host whose events and rules apply. */
  readonly host: Host;
  /** The events the hook handles, by the host's name (`SessionStart`, ...). */
  readonly events: readonly string[];
  /** Label of the consumer, shown in the test names. */
  readonly name?: string;

  /** Process mode: absolute path of the bundled entry, e.g. `dist/hook.js`. */
  readonly entry?: string;
  /** The arguments after the entry for `event`. Default: `[host, event]`. */
  readonly argv?: (event: string) => string[];
  /** Environment of the hook beyond the sandbox's; a function gets the sandbox (for temp dirs). */
  readonly env?: Readonly<Record<string, string>> | ((sb: Sandbox) => Record<string, string>);
  /** `bun` (default): `<running bun> <entry> ...argv`; `starter`: `getty-bun.sh run <entry> ...argv` with a ready slot. */
  readonly via?: "bun" | "starter";
  /** The plugin root with `bootstrap/` (starter mode). Default: the working directory. */
  readonly root?: string;
  /** The exit policy the entry sets. Default: that of `options(argv)`, else `"open"`. */
  readonly onFailure?: FailurePolicy;
  /** The bound on stdin the entry sets for `event`. Default: that of `options(argv)`, else 1 MiB. */
  readonly maxInputBytes?: (event: string) => number;

  /** In-process mode: the entry's `MainOptions` for the arguments after the entry, or null for another host. */
  readonly options?: (argv: string[]) => MainOptions | null;
  /**
   * The hosts `options` serves. Default: `[host]`, and then `options` must return null when
   * the argument that names `host` names the other host. Name both for an entry that serves both.
   */
  readonly hosts?: readonly Host[];
}

const OVERSIZE_LIMIT = 8 * 1024 * 1024;
const BOUND_MS = 30_000;
// beforeAll/afterAll: `status` under its own bound of BOUND_MS - 5000, up to 5 s more for
// run() to drain the pipes of a killed starter, then the slot (a copy of bun.exe on Windows)
const SETUP_MS = BOUND_MS + 10_000;
const TEXT = "Grüße from the conformance suite\n";
// the line main() writes for a failed hook, `agent-bun-runtime: <CODE>: <message>`
const RUNTIME_ERROR_LINE = /^agent-bun-runtime: [A-Z_]+: .*$/m;

/** A test that is registered either way; when `cond` is false it is skipped, its name and the console say why. */
function testWhen(cond: boolean, reason: string, name: string, fn: () => Promise<void> | void): void {
  if (cond) {
    test(name, fn, BOUND_MS);
    return;
  }
  console.warn(`[getty-bun-testing] SKIP ${name}: ${reason}`);
  test.skip(`${name} (SKIPPED: ${reason})`, fn);
}

/** Registers the conformance scenarios for one consumer entry. */
export function conformance(c: ConformanceEntry): void {
  if (c.entry === undefined && c.options === undefined) {
    throw new Error("conformance(): give `entry` (process mode), `options` (in-process mode) or both");
  }
  if (c.events.length === 0) throw new Error("conformance(): `events` is empty");
  if (c.entry !== undefined && !isAbsolute(c.entry)) {
    throw new Error(`conformance(): \`entry\` must be an absolute path, got ${JSON.stringify(c.entry)}`);
  }
  if (c.host === "codex") {
    const known = hostEvents("codex");
    for (const event of c.events) {
      if (!known.includes(event)) {
        throw new Error(`conformance(): Codex has no event ${JSON.stringify(event)} (known: ${known.join(", ")})`);
      }
    }
  }
  const argvOf = c.argv ?? ((event: string) => [c.host, event]);
  const optionsOf = (event: string): MainOptions | null => (c.options === undefined ? null : c.options(argvOf(event)));
  const policyOf = (event: string): FailurePolicy => c.onFailure ?? optionsOf(event)?.onFailure ?? "open";
  const boundOf = (event: string): number => c.maxInputBytes?.(event) ?? optionsOf(event)?.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES;

  describe(`getty-bun conformance: ${c.name ?? c.entry ?? "in-process"} (${c.host})`, () => {
    let sb: Sandbox;
    // The suite's own sandbox, off the module's cleanup list: a test file's `afterEach(cleanupAll)`
    // must not remove it between two scenarios, and this suite's end must not remove the test
    // file's own sandboxes.
    // Both hooks carry their own bound: `bun test` gives a hook 5 s, and the first `status` on a
    // fresh GETTY_HOME takes 1.3 to 2.2 s on a warm Windows machine but more than 5 s on a cold
    // CI runner (k87). `status` gets the bound of a scenario's run and is killed within the
    // hook's (on Windows with its tree), so the hook fails with the starter's own error.
    // `removeTree` waits at most 2 s for held files, on top of the removals themselves.
    beforeAll(async () => {
      sb = await createSandbox({ root: c.root ?? process.cwd() });
      if (c.via === "starter") await readySlot(sb, { timeoutMs: BOUND_MS - 5000 });
    }, SETUP_MS);
    afterAll(async () => {
      if (sb !== undefined) await removeTree(sb.tmp);
    }, SETUP_MS);

    const hookEnv = (): Record<string, string> => (typeof c.env === "function" ? c.env(sb) : { ...(c.env ?? {}) });

    // One run of the bundled entry for `event` with `stdin`; a host leaves stdin open unless `closed`.
    async function exec(event: string, stdin: string, closed = false): Promise<RunResult> {
      const entry = c.entry!;
      const args = argvOf(event);
      const env = { ...sb.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", ...hookEnv() };
      const r =
        c.via === "starter"
          ? await starter(sb, ["run", entryForStarter(sb.root, entry), ...args], { stdin, keepStdinOpen: !closed, env, timeoutMs: BOUND_MS - 5000 })
          : await run([process.execPath, entry, ...args], {
              env,
              cwd: sb.cwd,
              stdin,
              ...(closed ? {} : { keepStdinOpen: true }),
              timeoutMs: BOUND_MS - 5000,
            });
      if (r.timedOut) throw new Error(`the entry did not end within ${BOUND_MS - 5000} ms (stdin ${closed ? "closed" : "open"})\nstderr: ${r.err}`);
      return r;
    }

    if (c.entry !== undefined) {
      describe("process mode", () => {
        for (const event of c.events) {
          test(`${event}: valid input, stdin left open: the entry ends, exit 0, output follows the host rules, no failure line`, async () => {
            const r = await exec(event, hostInput(c.host, event));
            expectHostOutput(c.host, event, r);
            // onFailure "silent" ends a failed hook with exit 0 and empty stdout, which is a valid answer:
            // its one stderr line is all that tells a hook that failed from one that decided nothing
            const failure = RUNTIME_ERROR_LINE.exec(r.err);
            if (failure !== null) throw new Error(`the hook failed on valid input and ended with exit ${r.code}: ${failure[0]}\nstderr: ${r.err}`);
          }, BOUND_MS);

          const bad: Array<[string, string]> = [
            ["empty input", ""],
            ["not JSON", "this is not json"],
            ["a JSON array", "[]"],
            ["a JSON string", '"text"'],
            ["a truncated object", hostInput(c.host, event).slice(0, 40)],
            ["no hook_event_name", JSON.stringify({ session_id: "s", cwd: "/" })],
          ];
          for (const [what, input] of bad) {
            test(`${event}: ${what}: the failure exit of onFailure, empty stdout, one HOOK_INPUT_INVALID line`, async () => {
              expectHookFailure(await exec(event, input, true), policyOf(event), "HOOK_INPUT_INVALID");
            }, BOUND_MS);
          }

          const bound = boundOf(event);
          testWhen(
            bound <= OVERSIZE_LIMIT,
            `the bound for ${event} is ${bound} bytes, over the ${OVERSIZE_LIMIT} bytes this suite sends`,
            `${event}: input over maxInputBytes (${bound}): HOOK_INPUT_INVALID`,
            async () => {
              const head = `{"hook_event_name":${JSON.stringify(event)},"pad":"`;
              const tail = '"}';
              const input = head + "x".repeat(bound + 1 - head.length - tail.length) + tail;
              expect(Buffer.byteLength(input)).toBe(bound + 1);
              expectHookFailure(await exec(event, input, true), policyOf(event), "HOOK_INPUT_INVALID");
            },
          );

          // CRLF: whether a host or shell on Windows ever writes the hook object with CRLF line
          // breaks is not checked (both hosts write compact JSON, so the input has no line
          // break inside); the scenario checks that a hook which gets CRLF anyway reads it and
          // answers without a CR. Only Windows is tested for it; not run elsewhere.
          testWhen(
            process.platform === "win32",
            "not checked off Windows: the scenario runs on windows-latest or a Windows host only",
            `${event}: input with CRLF line breaks: exit 0, no CR in the output`,
            async () => {
              const pretty = JSON.stringify(JSON.parse(hostInput(c.host, event)), null, 2).replaceAll("\n", "\r\n");
              const r = await exec(event, `${pretty}\r\n`);
              expectHostOutput(c.host, event, r);
              expect(r.out.includes("\r")).toBe(false);
            },
          );
        }
      });
    }

    if (c.options !== undefined) {
      describe("in-process mode", () => {
        interface Driven {
          code: number;
          out: string;
          err: string;
          writes: number;
          calls: number;
        }
        // main() with the entry's options for `event`, `handler` instead of the entry's, `stdin` as the input.
        async function drive(event: string, handler: MainOptions["handler"], stdin = hostInput(c.host, event)): Promise<Driven> {
          const opts = optionsOf(event);
          if (opts === null) throw new Error(`options(${JSON.stringify(argvOf(event))}) returned null for the entry's own arguments`);
          const d: Driven = { code: -1, out: "", err: "", writes: 0, calls: 0 };
          d.code = await main({
            ...opts,
            handler: (context) => {
              d.calls++;
              return handler(context);
            },
            stdin: new Response(stdin).body!,
            stdout: (bytes) => {
              d.writes++;
              d.out += new TextDecoder().decode(bytes);
            },
            stderr: (line) => void (d.err += line),
            env: { ...hookEnv() },
            cwd: sb.cwd,
          });
          return d;
        }

        test("the options name the codec of the host and agree with the declared policy and bound", () => {
          for (const event of c.events) {
            const opts = optionsOf(event);
            expect(opts).not.toBeNull();
            expect(opts!.codec.host).toBe(c.host);
            if (c.onFailure !== undefined) expect(opts!.onFailure ?? "open").toBe(c.onFailure);
            if (c.maxInputBytes !== undefined) expect(opts!.maxInputBytes ?? DEFAULT_MAX_INPUT_BYTES).toBe(c.maxInputBytes(event));
          }
        });

        // an entry that serves one host answers the arguments of the other with null (its start
        // then refuses them); `hosts` names an entry that serves both
        const served = c.hosts ?? [c.host];
        for (const other of (["claude-code", "codex"] as const).filter((h) => !served.includes(h))) {
          const event = c.events[0]!;
          const foreign = argvOf(event).map((arg) => (arg === c.host ? other : arg));
          testWhen(
            foreign.some((arg, i) => arg !== argvOf(event)[i]),
            `the arguments ${JSON.stringify(argvOf(event))} do not name the host ${c.host}, so there is no foreign host to try`,
            `the options of the host ${c.host} return null for the arguments of ${other}`,
            () => {
              expect(c.options!(foreign)).toBeNull();
            },
          );
        }

        for (const event of c.events) {
          const rule = eventRule(c.host, event);
          const policy = (): FailurePolicy => policyOf(event);

          test(`${event}: no-decision: exit 0, nothing on stdout or stderr`, async () => {
            const d = await drive(event, () => ({ kind: "no-decision" }));
            expect(d).toMatchObject({ code: 0, out: "", err: "", writes: 0, calls: 1 });
          });

          if (rule.placement !== undefined) {
            const placement = rule.placement;
            test(`${event}: add-context at ${placement}: delivered as the host requires`, async () => {
              const d = await drive(event, () => ({ kind: "add-context", text: TEXT, audience: "model", placement }));
              expect(d.err).toBe("");
              expectHostOutput(c.host, event, { code: d.code, out: d.out, err: d.err });
              expect(JSON.parse(d.out).hookSpecificOutput.additionalContext).toBe(TEXT);
            });
            test(`${event}: 256 KiB of context arrives whole, written once`, async () => {
              const text = "x".repeat(256 * 1024);
              const d = await drive(event, () => ({ kind: "add-context", text, audience: "model", placement }));
              expectHostOutput(c.host, event, { code: d.code, out: d.out, err: d.err });
              expect(d.writes).toBe(1);
              expect(JSON.parse(d.out).hookSpecificOutput.additionalContext.length).toBe(text.length);
            });
          }

          if (rule.toolPermission === true) {
            test(`${event}: tool-permission deny with a reason`, async () => {
              const d = await drive(event, () => ({ kind: "tool-permission", decision: "deny", reason: "denied by the conformance suite" }));
              expectHostOutput(c.host, event, { code: d.code, out: d.out, err: d.err });
              expect(JSON.parse(d.out).hookSpecificOutput).toMatchObject({
                permissionDecision: "deny",
                permissionDecisionReason: "denied by the conformance suite",
              });
            });
          }

          if (rule.plainText === true) {
            test(`${event}: compaction-instructions as plain text and one LF`, async () => {
              const d = await drive(event, () => ({ kind: "compaction-instructions", text: "keep the file names" }));
              expectHostOutput(c.host, event, { code: d.code, out: d.out, err: d.err });
              expect(d.out).toBe("keep the file names\n");
            });
            // text the host would misread or drop is refused, never written
            const refused: Array<[string, string, string]> = [
              ["empty text", "", "HOOK_EFFECT_INVALID"],
              ["blank text", " \n\t", "HOOK_EFFECT_UNSUPPORTED"],
              ["text starting with a brace", "{", "HOOK_EFFECT_UNSUPPORTED"],
              ["text starting with a brace after white space", "\n  {\"a\":1}", "HOOK_EFFECT_UNSUPPORTED"],
            ];
            for (const [what, text, code] of refused) {
              test(`${event}: compaction-instructions with ${what}: ${code}, the failure exit of onFailure, empty stdout`, async () => {
                const d = await drive(event, () => ({ kind: "compaction-instructions", text }));
                expectHookFailure({ code: d.code, out: d.out, err: d.err }, policy(), code);
                expect(d.writes).toBe(0);
              });
            }
          }

          test(`${event}: a throwing handler: the failure exit of onFailure, empty stdout, one HANDLER_FAILED line`, async () => {
            const d = await drive(event, () => {
              throw new Error("conformance: the handler throws");
            });
            expectHookFailure({ code: d.code, out: d.out, err: d.err }, policy(), "HANDLER_FAILED");
            expect(d.writes).toBe(0);
          });

          test(`${event}: an effect the event cannot deliver: HOOK_EFFECT_UNSUPPORTED, empty stdout`, async () => {
            // add-context at a placement the event lacks, or on an event without any
            const placement = rule.placement === "prompt-input" ? "tool-result" : "prompt-input";
            const d = await drive(event, () => ({ kind: "add-context", text: TEXT, audience: "model", placement }));
            expectHookFailure({ code: d.code, out: d.out, err: d.err }, policy(), "HOOK_EFFECT_UNSUPPORTED");
            expect(d.writes).toBe(0);
          });

          test(`${event}: invalid input never reaches the handler`, async () => {
            const d = await drive(event, () => ({ kind: "no-decision" }), "this is not json");
            expectHookFailure({ code: d.code, out: d.out, err: d.err }, policy(), "HOOK_INPUT_INVALID");
            expect(d.calls).toBe(0);
          });
        }
      });
    }
  });
}
