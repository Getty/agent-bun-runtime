// The pin check of a consumer as a function: `gettyBun` in package.json against the starters'
// pin blocks. Offline; it reads package.json and the starter files, nothing else.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONTRACT_VERSION } from "../requires.js";

/** The contract version this package implements (`gettyBun.contractVersion`). */
export { CONTRACT_VERSION };

export interface PinOptions {
  /**
   * The starter files to check. Default: `bootstrap/getty-bun.sh` and `bootstrap/getty-bun.ps1`
   * next to the `package.json`, those that exist (at least one must).
   */
  readonly starters?: readonly string[];
  /** Also require that the running Bun is `gettyBun.bunVersion` (default true). */
  readonly runningBun?: boolean;
}

const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const PLATFORMS = ["linux", "darwin", "windows"];
const BEGIN = "# >>> getty-bun pin: generated, do not edit >>>";
const END = "# <<< getty-bun pin <<<";

/**
 * Checks `gettyBun` of the package.json at `pkgPath` (contract version 1, an exact stable
 * Bun version, optional `platforms`) against the pin block of each starter (`# version`
 * and, when `platforms` is declared, an equal `# platforms` line, and none when it is not),
 * and the running Bun. Throws one Error listing every finding. Checks no render: whether the
 * starters equal a fresh render of the install template is the consumer CI's job.
 */
export function pinMatches(pkgPath: string, options: PinOptions = {}): void {
  const findings: string[] = [];
  let pkg: unknown;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  } catch (error) {
    throw new Error(`pinMatches: cannot read ${pkgPath}: ${error}`);
  }
  const requirement = (pkg as { gettyBun?: unknown } | null)?.gettyBun;
  if (typeof requirement !== "object" || requirement === null || Array.isArray(requirement)) {
    throw new Error(`pinMatches: ${pkgPath} has no "gettyBun" object`);
  }
  const { contractVersion, bunVersion, platforms, ...rest } = requirement as Record<string, unknown>;
  for (const key of Object.keys(rest)) findings.push(`gettyBun.${key} is not a field of contract version 1`);
  if (contractVersion !== CONTRACT_VERSION) {
    findings.push(`gettyBun.contractVersion is ${JSON.stringify(contractVersion)}, this package implements ${CONTRACT_VERSION}`);
  }
  if (typeof bunVersion !== "string" || !VERSION.test(bunVersion)) {
    findings.push(`gettyBun.bunVersion is ${JSON.stringify(bunVersion)}, expected an exact stable version such as "1.4.5"`);
  }
  let declared: string[] | undefined;
  let platformsInvalid = false;
  if (platforms !== undefined) {
    if (
      !Array.isArray(platforms) ||
      platforms.length === 0 ||
      new Set(platforms).size !== platforms.length ||
      !platforms.every((p) => typeof p === "string" && PLATFORMS.includes(p))
    ) {
      platformsInvalid = true;
      findings.push(`gettyBun.platforms is ${JSON.stringify(platforms)}, expected a non-empty list of unique linux, darwin, windows`);
    } else {
      declared = platforms as string[];
    }
  }

  const dir = dirname(pkgPath);
  const starters =
    options.starters ?? ["getty-bun.sh", "getty-bun.ps1"].map((f) => join(dir, "bootstrap", f)).filter((f) => existsSync(f));
  if (starters.length === 0) findings.push(`no starter found (looked for bootstrap/getty-bun.sh and .ps1 next to ${pkgPath})`);
  for (const file of starters) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      findings.push(`cannot read starter ${file}: ${error}`);
      continue;
    }
    const lines = text.split(/\r?\n/);
    const begin = lines.indexOf(BEGIN);
    const end = lines.indexOf(END);
    if (begin < 0 || end < begin) {
      findings.push(`${file} has no pin block`);
      continue;
    }
    const block = lines.slice(begin + 1, end);
    const version = block.find((l) => l.startsWith("# version "))?.slice("# version ".length);
    if (version !== bunVersion) findings.push(`${file}: pin version is ${JSON.stringify(version)}, gettyBun.bunVersion is ${JSON.stringify(bunVersion)}`);
    const line = block.find((l) => l.startsWith("# platforms "));
    const want = declared === undefined ? undefined : `# platforms ${declared.join(" ")}`;
    // an invalid `platforms` is a finding already; comparing the starters' line with "none declared" would add a second
    if (!platformsInvalid && line !== want) {
      findings.push(`${file}: pin platforms line is ${JSON.stringify(line ?? null)}, expected ${JSON.stringify(want ?? null)} from gettyBun.platforms`);
    }
  }
  if (options.runningBun !== false && typeof bunVersion === "string" && Bun.version !== bunVersion) {
    findings.push(`the running Bun is ${Bun.version}, gettyBun.bunVersion is ${bunVersion}`);
  }
  if (findings.length > 0) throw new Error(`pinMatches: ${pkgPath}\n  ${findings.join("\n  ")}`);
}
