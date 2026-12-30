// The shape of a definition, for documents from elsewhere: `@lydie/plume/definition`, apart from
// the engine so that a bundle on a phone carries no Zod.
import { z } from "zod";

import { MARK_ROLES, NODE_ROLES } from "../names";
import { PlumeDefinitionError } from "./errors";
import { VERSION } from "./format";
import type { Definition, TextValue, View } from "./format";
import { loadDefinition } from "./load";
import type { Loaded, LoadOptions } from "./load";
import { ALWAYS, EVENTS, PASTE, RULES, STEPS, VIEWS } from "./registry";
import type { Kind, Params } from "./registry";
import { TEXTS } from "./values";

export { PlumeDefinitionError } from "./errors";
export type { Definition } from "./format";

const json = z.json();
const name = z.string().min(1);
// A node, mark or attribute. Content expressions have no other names, and a JavaScript object
// moves names such as "2" ahead of the rest.
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const own = z.string().regex(NAME, {
  error: "a name starts with a letter or _ and has only letters, digits and _ after it",
});
const oneOf = (table: object) => z.enum(Object.keys(table) as [string, ...string[]]);

const text: z.ZodType<TextValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.strictObject({ content: z.literal(true) }),
    z.strictObject({ join: z.array(text) }),
    z.strictObject({
      attr: name,
      as: z.literal("capitalised").optional(),
      or: text.optional(),
    }),
    z.strictObject({ builtin: oneOf(TEXTS), attr: name.optional(), or: text.optional() }),
  ]),
) as z.ZodType<TextValue>;

const view: z.ZodType<View> = z.lazy(() =>
  z.union([
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("rule") }),
      z.strictObject({ kind: z.literal("icon"), name }),
      z.strictObject({
        kind: z.literal("text"),
        text,
        style: z.enum(["body", "secondary", "mono", "title"]).optional(),
      }),
      z.strictObject({ kind: z.literal("image"), src: text, alt: text.optional() }),
      z.strictObject({
        kind: z.literal("pill"),
        text,
        tone: z.enum(["link", "neutral", "missing"]).optional(),
      }),
      z.strictObject({ kind: z.literal("component"), name, fallback: view }),
    ]),
    z.strictObject({ builtin: oneOf(VIEWS) }),
  ]),
) as z.ZodType<View>;

const has = (key: string) => (value: unknown) =>
  typeof value === "object" && value !== null && !Array.isArray(value) && key in value;

// An object with the marker key must be the special form; anything else is a plain value.
const special = (key: string, form: z.ZodType) =>
  z.unknown().superRefine((value, context) => {
    const wanted = has(key)(value) ? form : has("value")(value) ? literal : json;
    for (const { message, path } of wanted.safeParse(value).error?.issues ?? [])
      context.addIssue({ code: "custom", message, path: [...path] });
  });
const literal = z.strictObject({ value: json });

const given = special(
  "arg",
  z.strictObject({
    arg: name,
    alone: z.literal(true).optional(),
    type: z.enum(["string", "number", "integer", "fold"]).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    or: json.optional(),
    required: z.union([z.literal(true), z.literal("filled")]).optional(),
  }),
);
const matched = special(
  "group",
  z.strictObject({
    group: z.int().min(0),
    as: z.enum(["length", "integer", "lowercase", "fold"]).optional(),
    is: z.string().optional(),
    or: json.optional(),
  }),
);

function param(kind: Kind, value: z.ZodType): z.ZodType {
  if (typeof kind !== "string") return z.enum(kind as readonly [string, ...string[]]);
  switch (kind) {
    case "boolean":
      return z.boolean();
    case "integer":
      return z.int();
    case "attributes":
      return z.record(z.string(), value);
    case "value":
      return value;
  }
  return name;
}

function params(entry: { params: Params }, value: z.ZodType) {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, kind] of Object.entries(entry.params)) {
    const made = param(kind, value);
    if (key.endsWith("?")) shape[key.slice(0, -1)] = made.optional();
    else shape[key] = made;
  }
  return shape;
}

// One object of the built-ins of a table, told apart by the key that names them.
function builtins(
  table: Record<string, { params: Params }>,
  key: "do" | "kind",
  value: z.ZodType,
  more: Record<string, z.ZodType> = {},
) {
  const each = Object.entries(table).map(([builtin, entry]) =>
    z.strictObject({ [key]: z.literal(builtin), ...more, ...params(entry, value) }),
  );
  return z.discriminatedUnion(key, each as never, {
    error: ({ code, input }) =>
      code === "invalid_union" && has(key)(input)
        ? `there is no built-in ${JSON.stringify((input as Record<string, unknown>)[key])}`
        : undefined,
  });
}

const chain = z.array(builtins(STEPS, "do", given)).min(1);
const on = z.record(z.string(), builtins(EVENTS, "do", given)).optional();
const marker = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("bullet"), in: name.optional() }),
  z.strictObject({ kind: z.literal("checkbox"), checked: name, in: name.optional() }),
  z.strictObject({ kind: z.literal("number"), from: name, in: name.optional() }),
]);
const FILLS = z.enum(["neutral", "info", "warning", "danger", "success"]);
const style = z.strictObject({
  indent: z.number().optional(),
  marker: z.array(marker).optional(),
  bar: z.literal(true).optional(),
  fill: z
    .union([FILLS, z.strictObject({ attr: name, map: z.record(z.string(), FILLS), else: FILLS })])
    .optional(),
  title: text.optional(),
  column: z.strictObject({ width: name }).optional(),
  table: z.enum(["grid", "row", "cell"]).optional(),
});
const html = z
  .strictObject({
    tag: name,
    type: name,
    attributes: z
      .array(
        z.strictObject({
          attribute: own,
          data: name,
          as: z.enum(["json", "number", "fold"]).optional(),
          or: json.optional(),
          always: z.literal(true).optional(),
        }),
      )
      .optional(),
    content: z.string().optional(),
    caption: z.strictObject({ data: name, text }).optional(),
    text: text.optional(),
    textAttribute: name.optional(),
  })
  .optional();
const block = z.discriminatedUnion("tier", [
  z.strictObject({ tier: z.literal("text"), placeholder: text.optional(), on, html }),
  z.strictObject({
    tier: z.literal("container"),
    style: style.optional(),
    fold: z
      .strictObject({
        attribute: name,
        values: z.array(z.tuple([z.string(), z.string()])).min(1),
        line: z.strictObject({ attribute: name, is: json }).optional(),
      })
      .optional(),
    on,
    html,
  }),
  z.strictObject({ tier: z.literal("atom"), view, label: text, on, html }),
]);

const attrs = z
  .record(own, z.strictObject({ default: json.optional(), validate: z.string().optional() }))
  .optional();
const flag = z.boolean().optional();
const words = z.string().optional();
const nodeSpec = z.strictObject({
  name: own,
  content: words,
  marks: words,
  group: words,
  inline: flag,
  atom: flag,
  attrs,
  selectable: flag,
  draggable: flag,
  code: flag,
  whitespace: z.enum(["pre", "normal"]).optional(),
  definingAsContext: flag,
  definingForContent: flag,
  defining: flag,
  isolating: flag,
  linebreakReplacement: flag,
  tableRole: z.enum(["table", "row", "cell", "header_cell"]).optional(),
});
const markSpec = z.strictObject({
  name: own,
  attrs,
  inclusive: flag,
  excludes: words,
  group: words,
  spanning: flag,
  code: flag,
});

export const definitionSchema = z.strictObject({
  plume: z.literal(VERSION),
  name,
  schema: z.strictObject({
    topNode: own.optional(),
    nodes: z.array(nodeSpec),
    marks: z.array(markSpec).optional(),
  }),
  roles: z.partialRecord(z.enum([...NODE_ROLES, ...MARK_ROLES]), name),
  toggle: z
    .strictObject({ node: name, attributes: z.record(z.string(), json).optional() })
    .optional(),
  blocks: z.record(z.string(), block),
  rules: z.array(builtins(RULES, "kind", matched, { name, match: name })),
  commands: z.record(z.string(), chain),
  keys: z.array(
    z.strictObject({ key: name, only: z.enum(["apple", "other"]).optional(), do: chain }),
  ),
  track: z.array(name),
  always: z.array(oneOf(ALWAYS)),
  paste: z.array(oneOf(PASTE)),
  decorations: z.array(
    z.strictObject({
      group: name,
      by: z.enum(["engine", "host"]),
      node: name.optional(),
      language: name.optional(),
    }),
  ),
});

const pathOf = (path: readonly PropertyKey[]) =>
  path.reduce<string>(
    (out, part) =>
      typeof part === "number" ? `${out}[${part}]` : `${out}${out && "."}${String(part)}`,
    "",
  );

// A document from elsewhere, checked whole: its shape, then what it names. Throws a
// PlumeDefinitionError that says what is wrong and where.
export function parseDefinition(document: unknown): Definition {
  const shape = definitionSchema.safeParse(document);
  if (!shape.success)
    throw new PlumeDefinitionError(
      shape.error.issues.map(({ path, message }) => ({ path: pathOf(path), message })),
    );
  const definition = document as Definition;
  loadDefinition(definition);
  return definition;
}

// The same from the document's text, which also shows a member written twice: `JSON.parse` keeps
// the last one in silence.
export function readDefinition(text: string): Definition {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw new PlumeDefinitionError([{ path: "", message: (error as Error).message }]);
  }
  const twice = repeatedMembers(text);
  if (twice.length)
    throw new PlumeDefinitionError(
      twice.map((path) => ({ path: pathOf(path), message: "the member is there twice" })),
    );
  return parseDefinition(document);
}

export function loadDocument(text: string, options?: LoadOptions): Loaded {
  return loadDefinition(readDefinition(text), options);
}

// The paths of members an object of a valid JSON text has more than once.
function repeatedMembers(text: string): PropertyKey[][] {
  const found: PropertyKey[][] = [];
  type Level = { seen: Set<string> | null; at: PropertyKey };
  const levels: Level[] = [];
  const tokens = /"(?:[^"\\]|\\.)*"|[{}[\],:]/g;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const token = match[0];
    const level = levels[levels.length - 1];
    if (token === "{") levels.push({ seen: new Set(), at: "" });
    else if (token === "[") levels.push({ seen: null, at: 0 });
    else if (token === "}" || token === "]") levels.pop();
    else if (token === "," && level?.seen === null) level.at = (level.at as number) + 1;
    else if (
      token.startsWith('"') &&
      level?.seen &&
      /^\s*:/.test(text.slice(tokens.lastIndex, tokens.lastIndex + 80))
    ) {
      const name = JSON.parse(token) as string;
      level.at = name;
      if (level.seen.has(name)) found.push(levels.map(({ at }) => at));
      level.seen.add(name);
    }
  }
  return found;
}
