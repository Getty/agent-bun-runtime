// Fails when a `bun test --reporter=junit` report shows a skipped test that the allow-list
// does not name, or when a neverSkip file skipped a test or ran none.
// Usage: bun .github/scripts/assert-expected-skips.ts <expected-skips.json> <junit.xml>
// Entries that matched no skip are printed as a warning, not a failure: the list is
// corrected from that output.
import { readFileSync } from "node:fs";

interface Entry {
  file: string;
  reason: string;
  names?: string[];
}
interface List {
  expected: Entry[];
  neverSkip: string[];
}

const [listFile, junitFile] = process.argv.slice(2);
if (!listFile || !junitFile) {
  console.error("usage: assert-expected-skips.ts <expected-skips.json> <junit.xml>");
  process.exit(2);
}

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    console.error(`cannot read ${path}: ${(error as Error).message}`);
    process.exit(1);
  }
};
const list = JSON.parse(read(listFile)) as List;
const xml = read(junitFile);

const decode = (s: string): string =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]!) : undefined;
};

const root = /<testsuites\b[^>]*>/.exec(xml)?.[0];
if (!root || !/\btests="[1-9]\d*"/.test(root)) {
  console.error(`${junitFile} has no <testsuites> element or lists 0 tests`);
  process.exit(1);
}

interface Case {
  file: string;
  name: string;
  skipped: boolean;
}
const cases: Case[] = [...xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => ({
  file: (attr(m[1]!, "file") ?? "").replace(/\\/g, "/"),
  name: attr(m[1]!, "name") ?? "",
  skipped: /<skipped\b/.test(m[3] ?? ""),
}));

const used = new Set<Entry>();
const problems: string[] = [];
let skipCount = 0;
for (const c of cases) {
  if (!c.skipped) continue;
  skipCount++;
  const entry = list.expected.find((e) => e.file === c.file && (e.names === undefined || e.names.some((n) => c.name.includes(n))));
  if (entry) used.add(entry);
  else problems.push(`unexpected skip in ${c.file}: ${c.name}`);
}
for (const file of list.neverSkip) {
  const own = cases.filter((c) => c.file === file);
  if (own.length === 0) problems.push(`${file} ran no test (missing from the report)`);
  for (const c of own) if (c.skipped) problems.push(`${file} must never skip: ${c.name}`);
}

console.log(`tests=${cases.length} skipped=${skipCount} allowed-by=${used.size}/${list.expected.length} entries`);
for (const e of list.expected) {
  if (!used.has(e)) console.log(`::warning::allow-list entry matched no skip: ${e.file}${e.names ? ` [${e.names.join(" | ")}]` : ""}`);
}
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  process.exit(1);
}
