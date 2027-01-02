import {
  dominantEol,
  headFor,
  mergeFrontmatter,
  readContent,
  withId,
} from "@lydie/bridge-fs/browser";
import { toFileValue } from "@lydie/contract";
import type { DefinitionInput, Properties } from "@lydie/contract";
import { frontmatterBlock } from "@lydie/contract/files";

import type { Page } from "./pages.ts";

const COMMENT = /^\s*#|\s#\s/m;

// Frontmatter the workspace has no place for: nested values, comments, text that is no YAML.
function holdsMore(text: string): boolean {
  const { prefix, frontmatter, frontmatterError, properties } = readContent(text);
  if (frontmatterError !== null || COMMENT.test(prefix)) return true;
  return Object.keys(frontmatter ?? {}).some(
    (key) => key !== "id" && !Object.hasOwn(properties, key),
  );
}

export type RowSchema = DefinitionInput["properties"];

// Properties as a file has them: what a relation names as links, and in one order everywhere.
function fileValues(
  properties: Properties,
  schema: RowSchema,
  linkFor: (id: string) => string | null,
): Properties {
  const byKey = new Map(schema.map((p) => [p.key, p]));
  const keys = [
    ...schema.map((p) => p.key).filter((key) => Object.hasOwn(properties, key)),
    ...Object.keys(properties)
      .filter((key) => !byKey.has(key))
      .sort(),
  ];
  return Object.fromEntries(
    keys.map((key) => {
      const p = byKey.get(key);
      const value = properties[key]!;
      return [key, p ? toFileValue(p, value, { linkFor }) : value];
    }),
  );
}

// The file of a page, the same on every device, or null for a collection that is only a folder.
// `current`: what the file here says. Frontmatter in it that the workspace cannot hold stays.
export function fileText(
  id: string,
  page: Page,
  current: string | null,
  schema: RowSchema,
  linkFor: (id: string) => string | null,
): string | null {
  const values = fileValues(page.properties, schema, linkFor);
  if (page.database && page.body === "" && Object.keys(values).length === 0) return null;
  const eol = dominantEol(page.body);
  if (current !== null && holdsMore(current)) {
    const { prefix, frontmatter, frontmatterError } = readContent(withId(current, id));
    if (frontmatterError !== null) return prefix + page.body;
    return headFor(prefix, mergeFrontmatter(frontmatter, values), eol) + page.body;
  }
  const head = Object.hasOwn(values, "id") ? values : { id, ...values };
  return frontmatterBlock(head, eol) + page.body;
}

// What changed in a file's properties, by what the two texts say. `resolved`: the new ones, with links
// as the ids of what they name.
export function changedProperties(
  before: string | null,
  after: string,
  resolved: Properties,
): { set: Properties; unset: string[] } | null {
  const [was, now] = [readContent(before ?? ""), readContent(after)];
  if (now.frontmatterError !== null) return null;
  const set: Properties = {};
  const unset: string[] = [];
  for (const key of new Set([...Object.keys(was.properties), ...Object.keys(now.properties)])) {
    if (!Object.hasOwn(now.properties, key)) unset.push(key);
    else if (JSON.stringify(was.properties[key]) !== JSON.stringify(now.properties[key])) {
      set[key] = Object.hasOwn(resolved, key) ? resolved[key]! : now.properties[key]!;
    }
  }
  return Object.keys(set).length || unset.length ? { set, unset } : null;
}

// For a copy, which is a page of its own.
export function withoutId(text: string, id: string): string {
  const { id: own, prefix, body, frontmatter } = readContent(text);
  if (own !== id) return text;
  if (Object.keys(frontmatter!).length === 1) return body;
  return prefix.replace(/^id[ \t]*:[^\r\n]*\r?\n/m, "") + body;
}

export const bodyOf = (text: string | null) => (text === null ? "" : readContent(text).body);

// JSON whose text does not depend on the order keys were written in.
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

type Part = { id: string };

function mergeParts<T extends Part>(from: readonly T[], to: readonly T[], now: readonly T[]): T[] {
  const before = new Map(from.map((x) => [x.id, stableJson(x)]));
  const current = new Map(now.map((x) => [x.id, x]));
  const wanted = new Set(to.map((x) => x.id));
  const out: T[] = [];
  for (const item of to) {
    const was = before.get(item.id);
    // Not changed here: as it is now, or gone if someone deleted it meanwhile.
    if (was !== stableJson(item)) out.push(item);
    else if (current.has(item.id)) out.push(current.get(item.id)!);
  }
  for (const item of now) if (!wanted.has(item.id) && !before.has(item.id)) out.push(item);
  return out;
}

// A collection's definition with what changed from `from` to `to` put into what it is by now.
export function mergeDefinition(
  from: DefinitionInput | null,
  to: DefinitionInput,
  now: DefinitionInput | null,
): DefinitionInput {
  if (!from || !now) return to;
  return {
    config: stableJson(from.config) === stableJson(to.config) ? now.config : to.config,
    properties: mergeParts(from.properties, to.properties, now.properties),
    views: mergeParts(from.views, to.views, now.views),
  };
}

// How many words two texts do not share.
function distance(a: string, b: string): number {
  const count = new Map<string, number>();
  for (const word of a.split(/\s+/)) count.set(word, (count.get(word) ?? 0) + 1);
  for (const word of b.split(/\s+/)) count.set(word, (count.get(word) ?? 0) - 1);
  return [...count.values()].reduce((sum, n) => sum + Math.abs(n), 0);
}

// What a file was before another program changed it. One that read the file before the last changes from
// elsewhere were written, and saved it whole after, did not mean to take those back: of `agreed` and what
// the file said `earlier`, the one the new text is closest to. Exactly an earlier text is someone going back.
export function baseOf(agreed: string, earlier: readonly string[], now: string): string {
  if (earlier.includes(now)) return agreed;
  let [base, least] = [agreed, distance(agreed, now)];
  for (const text of earlier.toReversed()) {
    const steps = distance(text, now);
    if (steps < least) [base, least] = [text, steps];
  }
  return base;
}
