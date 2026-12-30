import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { operations } from "@lydie/contract";
import type { AnyOperation } from "@lydie/contract";

import { readRecordings, readSeed } from "./files.ts";
import { memoryHost } from "./host.ts";
import { sameJson } from "./recording.ts";
import type { Step } from "./recording.ts";
import { replay } from "./replay.ts";
import { recordSuite } from "./scripts.ts";

const recordings = readRecordings();
const suite = await recordSuite();

describe("replayed on the memory store", () => {
  for (const [name, recording] of recordings) {
    test(name, async () => {
      const seed = recording.seed ? readSeed(recording.seed) : null;
      expect(await replay(recording, seed, memoryHost(recording.mode))).toBeNull();
    });
  }
});

test("the files are what the scripts record (`bun run conformance`)", () => {
  for (const seed of suite.seeds) expect(readSeed(seed.name)).toEqual(seed);
  const written = [...recordings.keys()];
  expect(written).toEqual([...suite.recordings.keys()].sort());
  const changed = written.filter(
    (name) => !sameJson(recordings.get(name), suite.recordings.get(name)),
  );
  expect(changed).toEqual([]);
});

const steps = [...recordings.values()].flatMap((r) => r.steps);
const of = (id: string) => (step: Step) => step.do === "execute" && step.operation === id;

test("every operation is recorded taking an input, lacking its scope and given a wrong input", () => {
  const missing: string[] = [];
  for (const op of Object.values(operations) as AnyOperation[]) {
    const own = steps.filter(of(op.id));
    const refusedWith = (code: string) => own.some(({ expect: e }) => e.error?.code === code);
    if (!own.some(({ expect: e }) => !e.error)) missing.push(`${op.id}: no success`);
    if (!refusedWith("forbidden")) missing.push(`${op.id}: no missing scope`);
    if (!refusedWith("invalid_input")) missing.push(`${op.id}: no wrong input`);
  }
  expect(missing).toEqual([]);
});

// Every place in the source that refuses something, as a pattern of its words.
type Site = { where: string; code: string; pattern: RegExp };

function refusalSites(): Site[] {
  const src = join(import.meta.dir, "../src");
  const sites: Site[] = [];
  for (const path of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    // Windows separates with a backslash.
    const file = path.replaceAll("\\", "/");
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || file.startsWith("layout")) continue;
    const text = readFileSync(join(src, file), "utf8");
    const call =
      /(?:new LydieError\(\s*"(\w+)",|\bfail\()\s*(`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'[^']*')/g;
    for (const match of text.matchAll(call)) {
      const words = match[2]!.slice(1, -1).split(/\$\{(?:[^{}]|\{[^{}]*\})*\}/);
      const pattern = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^]*");
      const line = text.slice(0, match.index).split("\n").length;
      sites.push({
        where: `${file}:${line}`,
        code: match[1] ?? "invalid_input",
        pattern: new RegExp(`^${pattern}$`),
      });
    }
  }
  return sites;
}

// What an automation's action says comes after the automation's name.
const bare = (message: string) => message.replace(/^Automation "[^"]*": /, "");

// Refusals no workspace and input lead to, and why.
const OUT_OF_REACH: Record<string, string> = {
  "attachments.ts invalid_input ^Empty attachment$": "addAttachment, before it runs an operation",
  "runtime.ts invalid_input ^A step that makes or restores something cannot be undone by name$":
    "recordings name no steps: src/named-step.test.ts",
  "database/automations.ts invalid_input ^At most [^]* automations$": "the schema's limit is first",
  "handlers/doc.ts internal ^[^]* is not supported by this backend$": "both stores have every port",
  "handlers/history.ts internal ^Empty history id$": "an invariant",
  'handlers/template.ts not_found ^There is no template "[^]*"$': "the schema lists the templates",
  "runtime.ts internal ^[^]* emitted undeclared event [^]*$": "an invariant",
  "runtime.ts internal ^[^]* is not composite and cannot run [^]*$": "an invariant",
  "runtime.ts internal ^[^]* is not composite and cannot run actions$": "an invariant",
  "runtime.ts internal ^[^]* returned invalid output$": "an invariant",
  "runtime.ts invalid_input ^[^]* is a query, not an operation to apply$": "an invariant",
};

test("every refusal the core has is recorded, but for those listed as out of reach", () => {
  const errors = steps.flatMap(({ expect: e }) => (e.error ? [e.error] : []));
  const unseen = refusalSites().filter(
    ({ code, pattern }) =>
      !errors.some(
        (e) => e.code === code && e.message !== undefined && pattern.test(bare(e.message)),
      ),
  );
  const sites = unseen.map(
    ({ where, code, pattern }) => `${where.replace(/:\d+$/, "")} ${code} ${pattern.source}`,
  );
  expect([...new Set(sites)].sort()).toEqual(Object.keys(OUT_OF_REACH).sort());
});
