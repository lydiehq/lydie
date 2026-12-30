import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Random } from "./random";
import type { SchemaJson } from "./runner";

const packages = join(import.meta.dir, "../..");

type Spec = { name: string };
type ListedSchema = { topNode: string; nodes: Spec[]; marks?: Spec[] };

// The schema in a Plume definition (packages/plume/SPEC.md), read as a file: Lydie's are fixtures
// here, and gone once Plume has a repository of its own.
function definitionSchema(file: string): SchemaJson | null {
  const path = join(packages, file);
  if (!existsSync(path)) return null;
  const { schema } = JSON.parse(readFileSync(path, "utf8")) as { schema: ListedSchema };
  const byName = (specs: Spec[] = []) =>
    Object.fromEntries(specs.map(({ name, ...spec }) => [name, spec]));
  return {
    topNode: schema.topNode,
    nodes: byName(schema.nodes),
    marks: byName(schema.marks),
  } as SchemaJson;
}

const standard = definitionSchema("plume/definitions/standard.json")!;

// prosemirror-test-builder's schema: prosemirror-schema-basic with the list nodes.
const testSchema: SchemaJson = {
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    blockquote: { content: "block+", group: "block", defining: true },
    horizontal_rule: { group: "block" },
    heading: {
      attrs: { level: { default: 1, validate: "number" } },
      content: "inline*",
      group: "block",
      defining: true,
    },
    code_block: { content: "text*", marks: "", group: "block", code: true, defining: true },
    text: { group: "inline" },
    image: {
      inline: true,
      attrs: {
        src: { validate: "string" },
        alt: { default: null, validate: "string|null" },
        title: { default: null, validate: "string|null" },
      },
      group: "inline",
      draggable: true,
    },
    hard_break: { inline: true, group: "inline", selectable: false },
    ordered_list: {
      attrs: { order: { default: 1, validate: "number" } },
      content: "list_item+",
      group: "block",
    },
    bullet_list: { content: "list_item+", group: "block" },
    list_item: { defining: true, content: "paragraph block*" },
  },
  marks: {
    link: {
      attrs: { href: { validate: "string" }, title: { default: null, validate: "string|null" } },
      inclusive: false,
    },
    em: {},
    strong: {},
    code: { code: true },
  },
};

const { nodes, marks } = testSchema;

// Variants the upstream tests make of it, and their own small schemas.
export const namedSchemas: { [name: string]: SchemaJson } = {
  test: testSchema,
  standard,
  lydie: definitionSchema("plume-lydie/definitions/lydie.json") ?? standard,
  hosted: definitionSchema("plume-lydie/definitions/hosted.json") ?? standard,
  linebreak: {
    nodes: {
      ...nodes,
      hard_break: { ...nodes.hard_break, linebreakReplacement: true, leafText: "\n" as never },
    },
    marks,
  },
  headAndBody: {
    nodes: {
      ...nodes,
      doc: { content: "heading body" },
      body: { content: "block+" },
      iso: { group: "block", content: "block+", isolating: true },
    },
    marks,
  },
  titled: {
    nodes: { ...nodes, title: { content: "text*" }, doc: { content: "title? block*", marks: "_" } },
    marks,
  },
  sections: {
    nodes: {
      doc: { content: "head? block* sect* closing?" },
      para: { content: "text*", group: "block" },
      head: { content: "text*", marks: "" },
      figure: { content: "caption figureimage", group: "block" },
      quote: { content: "block+", group: "block" },
      figureimage: {},
      caption: { content: "text*", marks: "" },
      sect: { content: "head block* sect*" },
      closing: { content: "text*" },
      text: { group: "inline" },
      fixed: { content: "head para closing", group: "block" },
    },
    marks: { em: {} },
  },
  counted: {
    nodes: {
      doc: { content: "(pair | row{2,3})+ end?" },
      pair: { content: "cell{2} note?", isolating: true },
      row: { content: "cell (note cell)* | note{1,}", definingAsContext: true },
      cell: { content: "(text | dot)*", marks: "m1 loud", attrs: { n: { default: 0 } } },
      note: { content: "(text dot?){0,3}", definingForContent: true, whitespace: "pre" },
      end: { content: "row? cell+", marks: "_" },
      text: {},
      dot: { inline: true, marks: "", attrs: { id: { default: null } }, atom: true },
      box: { inline: true, content: "text*" },
    },
    marks: {
      m1: { excludes: "", attrs: { id: { default: 0 } } },
      m2: { group: "loud", excludes: "loud" },
      m3: { group: "loud", inclusive: false },
      m4: { excludes: "_" },
    },
  },
};

const attributeSpecs = [
  { default: null },
  { default: 1, validate: "number" },
  { default: "x" },
  { default: { b: 1, "10": 2, "2": [null, true] } },
  { default: false, validate: "boolean|null" },
  { validate: "string" },
  {},
];

function randomAttrs(random: Random, required: number) {
  const attrs: { [name: string]: object } = {};
  const count = random.int(3);
  for (let i = 0; i < count; i++) {
    const spec = random.pick(attributeSpecs);
    if (!("default" in spec) && !random.chance(required)) continue;
    attrs[random.pick(["level", "id", "7", "kind", "10"])] = spec;
  }
  return attrs;
}

function randomExpr(random: Random, names: readonly string[], depth: number): string {
  const atom = () =>
    depth > 0 && random.chance(0.35)
      ? `(${randomExpr(random, names, depth - 1)})`
      : random.pick(names);
  const repeated = () => {
    const suffix = random.weighted([
      [5, ""],
      [3, "*"],
      [3, "+"],
      [2, "?"],
      [1, "{2}"],
      [1, "{1,2}"],
      [1, "{0,2}"],
      [1, "{1,}"],
      [0.3, "{0}"],
      [0.3, "{2, 3}"],
      [0.2, "+?"],
    ]);
    return atom() + suffix;
  };
  const parts = Array.from({ length: 1 + random.int(3) }, repeated);
  return parts.join(random.chance(0.4) ? " | " : " ");
}

const brokenExprs = [
  "a b (",
  "a{",
  "a{x}",
  "nothing",
  "a | | b",
  "a)",
  "a{2",
  "*",
  "a text",
  "a,b",
  "(a b",
  "(a?)+",
];

export function randomSchema(random: Random): SchemaJson {
  const blockNames = random.some(["a", "b", "c", "d", "e", "f", "3"], 0.75);
  if (blockNames.length < 2) blockNames.push("a", "b");
  const specs: SchemaJson["nodes"] = {};
  const inlineNames = ["text", ...random.some(["i", "j", "k"], 0.5)];
  const markNames = random.some(["m", "n", "o", "p"], 0.7);
  const anyMarks = (separator = " ") =>
    random.weighted([
      [3, undefined],
      [2, "_"],
      [1, ""],
      [2, random.some([...markNames, ...(markNames.length ? ["loud"] : [])], 0.5).join(separator)],
    ]);
  for (const name of blockNames) {
    const spec: (typeof specs)[string] = { group: random.pick(["block", "block", "block g", "g"]) };
    const kind = random.next();
    if (kind < 0.4) spec.content = randomExpr(random, [...inlineNames, "inline"], 1);
    else if (kind < 0.85) spec.content = randomExpr(random, [...blockNames, "block"], 2);
    if (random.chance(0.02)) spec.content = random.pick(brokenExprs);
    if (random.chance(0.3)) spec.attrs = randomAttrs(random, 0.3) as never;
    for (const flag of [
      "defining",
      "definingAsContext",
      "definingForContent",
      "isolating",
      "atom",
      "code",
    ])
      if (random.chance(0.15)) spec[flag] = true;
    if (random.chance(0.1)) spec.whitespace = random.pick(["pre", "normal"]);
    const allowed = anyMarks();
    if (allowed !== undefined) spec.marks = allowed;
    specs[name] = spec;
  }
  for (const name of inlineNames) {
    const spec: (typeof specs)[string] = { group: "inline" };
    if (name !== "text") {
      spec.inline = true;
      if (random.chance(0.3)) spec.attrs = randomAttrs(random, 0.3) as never;
      if (random.chance(0.25)) spec.content = random.pick(["text*", "text?", "inline*"]);
      else if (name === "i" && random.chance(0.5)) spec.linebreakReplacement = true;
      if (random.chance(0.3)) spec.leafText = random.pick(["\n", "[i]", "😀"]) as never;
      if (random.chance(0.2)) spec.atom = true;
    }
    specs[name] = spec;
  }
  const names = Object.keys(specs);
  const ordered: SchemaJson["nodes"] = {
    doc: { content: randomExpr(random, [...blockNames, "block"], 2) },
  };
  if (random.chance(0.3)) ordered.doc!.marks = "_";
  if (random.chance(0.2)) ordered.doc!.attrs = { meta: { default: null } };
  while (names.length) {
    const name = names.splice(random.int(names.length), 1)[0]!;
    ordered[name] = specs[name]!;
  }
  const ownMarks: SchemaJson["marks"] = {};
  for (const name of markNames) {
    const spec: { [key: string]: unknown } = {};
    if (random.chance(0.4)) spec.attrs = randomAttrs(random, 0.3);
    if (random.chance(0.3)) spec.inclusive = false;
    if (random.chance(0.4)) spec.group = "loud";
    if (random.chance(0.4)) spec.excludes = random.pick(["", "_", name, "m", "loud", "n o"]);
    ownMarks[name] = spec;
  }
  const schema: SchemaJson = { nodes: ordered, marks: ownMarks };
  if (random.chance(0.02)) breakSchema(random, schema);
  return schema;
}

// What `new Schema` refuses.
function breakSchema(random: Random, schema: SchemaJson) {
  const { nodes } = schema;
  random.pick([
    () => delete nodes.doc,
    () => delete nodes.text,
    () => (schema.topNode = "missing"),
    () => (nodes.text!.attrs = { id: { default: 1 } }),
    () => (schema.marks = { ...schema.marks, doc: {} }),
    () => (nodes.doc!.linebreakReplacement = true),
    () => {
      nodes.x = { inline: true, linebreakReplacement: true };
      nodes.y = { inline: true, linebreakReplacement: true };
    },
    () => (schema.marks = { ...schema.marks, z: { excludes: "missing" } }),
    () => (nodes.doc!.marks = "missing"),
  ])();
}
