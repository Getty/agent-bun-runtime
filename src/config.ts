// `@getty/agent-bun-runtime/config`: YAML on Bun's own parser and the `requires:` block
// (ADR 0015). Import it where a plugin reads its configuration; nothing here runs on import.
export { ConfigError, parseYaml, readYamlFile, stringifyYaml } from "./yaml.js";
export type { ParseYamlOptions, StrictRules } from "./yaml.js";
export {
  CONTRACT_VERSION,
  checkRequirements,
  formatFindings,
  parseRequirements,
  requirementsMet,
  requirementsOf,
} from "./requires.js";
export type {
  EnvRequirement,
  Finding,
  RequiredHost,
  RequiredPlatform,
  Requirements,
  RequirementsContext,
  ToolRequirement,
} from "./requires.js";
