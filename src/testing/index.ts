// `@getty/agent-bun-runtime/testing`: the test kit for getty-bun consumers. Import it from test
// files only, never from a hook entry: nothing in the main entry points imports it, so a hook
// bundle stays free of it (test/gate/testing-isolation.test.ts holds that).
export { conformance, type ConformanceEntry } from "./conformance.js";
export { buildEnv, cleanupAll, pathWithoutBun, scopedDirs, track } from "./env.js";
export {
  eventRule,
  expectHookFailure,
  expectHostOutput,
  failureExit,
  hostEvents,
  hostInput,
  hostInputObject,
  type FailurePolicyName,
  type Host,
} from "./host.js";
export { CLAUDE_CODE_GENERIC_INPUT, CLAUDE_CODE_INPUTS, CODEX_INPUTS, type JsonObject } from "./host-inputs.js";
export { makeHostile, hostileEnv, markersLeft, type Hostile } from "./hostile.js";
export { CONTRACT_VERSION, pinMatches, type PinOptions } from "./pin.js";
export { killTree, run, type KillableProcess, type RunOptions, type RunResult } from "./run.js";
export { sandbox, useMirror, type Sandbox, type SandboxOptions } from "./sandbox.js";
export { archivePath, startServer, type FixtureServer, type RequestRecord, type ServerOptions } from "./server.js";
export {
  readySlot,
  starter,
  starterCmd,
  starterKind,
  status,
  type StarterKind,
  type StarterOptions,
  type StatusJson,
} from "./starter.js";
export { withCrlf, writeYaml, yamlDir, type YamlFixtureOptions } from "./yaml.js";
