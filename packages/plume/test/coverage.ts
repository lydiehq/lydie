// What a set of recordings covers of the definitions they are on: every built-in, command, key,
// step of a chain, rule, event and kind of block that applied in one of them, and where.
import { expect } from "bun:test";
import { readFileSync } from "node:fs";

import { TURN_INTO_TYPES } from "../src/commands/turn-into";
import type { Definition, Step } from "../src/definition/format";
import { fileName, record } from "./conformance";
import type { AuthoredScript, Suite } from "./conformance";

// By section and name, the recordings (file names) it applied in.
export type Coverage = Map<string, Map<string, Set<string>>>;

type Parts = Pick<Definition, "blocks" | "rules" | "commands" | "keys" | "always" | "paste">;

const keyName = ({ key, only }: Definition["keys"][number]) => (only ? `${key} (${only})` : key);

type Counted = [section: string, name: string];

// What each path of a definition counts for.
function partsOf(definition: Parts) {
  const parts = new Map<string, Counted[]>();
  const chain = (path: string, steps: Step[], section: string, name: string) => {
    for (const [index, step] of steps.entries()) {
      const { do: builtin } = step;
      const alike = steps.filter((each) => each.do === builtin);
      const which = alike.length > 1 ? `${builtin} (${alike.indexOf(step) + 1})` : builtin;
      parts.set(`${path}[${index}]`, [
        [section, name],
        ["built-ins", builtin],
        // Its state holds what the answer finds.
        ...(builtin === "respond" ? [["built-ins", "always pendingPages"] as Counted] : []),
        ...(steps.length > 1 ? [["steps of chains", `${name} › ${which}`] as Counted] : []),
      ]);
    }
  };
  for (const [name, steps] of Object.entries(definition.commands))
    chain(`commands.${name}`, steps, "commands", name);
  for (const [index, key] of definition.keys.entries())
    chain(`keys[${index}].do`, key.do, "keys", keyName(key));
  for (const [index, { name, kind }] of definition.rules.entries())
    parts.set(`rules[${index}]`, [
      ["rules", name],
      ["built-ins", `rule ${kind}`],
    ]);
  for (const [name, block] of Object.entries(definition.blocks)) {
    for (const [event, { do: builtin }] of Object.entries(block.on ?? {}))
      parts.set(`blocks.${name}.on.${event}`, [
        ["events", `${name} ${event}`],
        ["built-ins", `event ${builtin}`],
      ]);
  }
  for (const part of ["always", "paste"] as const) {
    for (const [index, name] of definition[part].entries())
      parts.set(`${part}[${index}]`, [["built-ins", `${part} ${name}`]]);
  }
  return parts;
}

// Every node and mark type in what a recording shows.
function typesIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const each of value) typesIn(each, found);
  else if (typeof value === "object" && value !== null) {
    const { type } = value as { type?: unknown };
    if (typeof type === "string") found.add(type);
    for (const each of Object.values(value)) typesIn(each, found);
  }
  return found;
}

export function coverageOf(suite: Suite, scripts: readonly AuthoredScript[]): Coverage {
  const coverage: Coverage = new Map();
  const at = (section: string, name: string) => {
    let names = coverage.get(section);
    if (!names) coverage.set(section, (names = new Map()));
    let files = names.get(name);
    if (!files) names.set(name, (files = new Set()));
    return files;
  };
  for (const script of scripts) {
    const file = fileName(script);
    const { definition: of, preset, choice } = suite[script.schema]!;
    const definition = of({ ...(script.tables ? { tables: script.tables } : {}), ...choice });
    const parts = partsOf(definition);
    for (const counted of parts.values()) for (const [section, name] of counted) at(section, name);
    for (const name of Object.keys(definition.blocks)) at("blocks", name);

    const traced: Suite = {
      [script.schema]: {
        ...suite[script.schema]!,
        preset: (asked) =>
          preset(asked, (path, applied) => {
            if (!applied) return;
            for (const [section, name] of parts.get(path) ?? []) at(section, name).add(file);
          }),
      },
    };
    const recorded = record(traced, script);
    const shown = typesIn([
      recorded.start.blocks,
      recorded.steps.map(({ expect }) => expect.blocks),
    ]);
    for (const name of Object.keys(definition.blocks))
      if (shown.has(name)) at("blocks", name).add(file);
    if (!("turnInto" in definition.commands)) continue;
    for (const type of TURN_INTO_TYPES) at("turnInto", type);
    for (const step of recorded.steps) {
      if (step.do !== "intent" || step.intent.name !== "turnInto" || !step.expect.handled) continue;
      const { args } = step.intent as { args: string | { type: string } };
      at("turnInto", typeof args === "string" ? args : args.type).add(file);
    }
  }
  return coverage;
}

// `gaps`: why nothing covers an entry, by `section: name`.
export type Gaps = Record<string, string>;

export function uncovered(coverage: Coverage): string[] {
  return [...coverage].flatMap(([section, names]) =>
    [...names].filter(([, files]) => !files.size).map(([name]) => `${section}: ${name}`),
  );
}

const code = (name: string) => `\`${name.replaceAll("|", "\\|")}\``;

// The report as Markdown: each entry with the first recordings that cover it.
export function coverageReport(coverage: Coverage, gaps: Gaps): string {
  const lines = [
    "# What the recordings cover",
    "",
    "Written by `bun run coverage`; a test fails when it is stale, or when something new in the",
    "definition is in no recording. Each entry applied (it did not only decline) in the recordings",
    "named: the first three, and how many there are.",
    "",
  ];
  const missing = uncovered(coverage);
  const all = [...coverage.values()].reduce((sum, names) => sum + names.size, 0);
  lines.push(`${all - missing.length} of ${all} entries are covered.`, "");
  if (missing.length) {
    lines.push("## Gaps", "");
    for (const entry of missing) lines.push(`- ${entry}: ${gaps[entry] ?? "**no reason given**"}`);
    lines.push("");
  }
  for (const [section, names] of coverage) {
    lines.push(`## ${section[0]!.toUpperCase()}${section.slice(1)}`, "");
    for (const [name, files] of [...names].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const some = [...files].slice(0, 3).map((file) => code(file.replace(/\.json$/, "")));
      const more = files.size > 3 ? ` and ${files.size - 3} more` : "";
      lines.push(`- ${code(name)}: ${files.size ? some.join(", ") + more : "none"}`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// Fails when something in a definition is in no recording and not among the gaps, when a gap is
// covered by now, and when the report is stale.
export function expectCoverage(
  suite: Suite,
  scripts: readonly AuthoredScript[],
  gaps: Gaps,
  report: string,
) {
  const coverage = coverageOf(suite, scripts);
  expect(uncovered(coverage).sort()).toEqual(Object.keys(gaps).sort());
  expect(readFileSync(report, "utf8")).toBe(coverageReport(coverage, gaps));
}
