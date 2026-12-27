import type { MarkType, Node, NodeType, Schema } from "prosemirror-model";

import { attributeValue } from "./attributes";
import { prosemirror } from "./engine";
import { Generator } from "./generate";
import type { At, PlumeCase, PlumeOp } from "./intents";
import { definitionTexts } from "./plume";
import { Random } from "./random";
import { readSchema } from "./runner";
import type { Json } from "./runner";
import { namedSchemas } from "./schemas";

const words = [
  "a",
  "note",
  "hello",
  "world wide",
  "Two words",
  " ",
  "  ",
  "one, two",
  "HELLO",
  "naïve",
  "漢字",
  "😀",
  "👩‍👧",
  "e\u0301",
  "İx",
  "12",
  "x_y",
  "*b",
  "\u00a0",
  "\u2028",
  "\ufffc",
  "`c",
];

// What the rules are written with, most of it whole, so that they run.
const typed = [
  "- ",
  "* ",
  "1. ",
  "7) ",
  "[] ",
  "[ ] ",
  "[x] ",
  "- [ ] ",
  "# ",
  "### ",
  "> ",
  "```",
  "```ts ",
  "``` ",
  "---",
  "***",
  "___ ",
  "**bold**",
  "*it*",
  "_it_",
  "__b__",
  "~~s~~",
  "~s~",
  "`code`",
  "==h==",
  "[a](b)",
  "[text](https://a.b/c) ",
  "![alt](src)",
  "https://a.bc ",
  "www.a.bc ",
  "[[Page]]",
  "[[Page|alias]]",
  "[[Page#head]]",
  "![[Page]]",
  "![[pic.png]]",
  "$x+1$",
  "$$",
  "$$ ",
  "[!note] ",
  "[!tip]- ",
  "> [!warning]+ ",
  "[^1]",
  "[^1]: ",
  ":::",
  "--",
  "...",
  "->",
  '"q" ',
  "+ ",
  ">>> ",
  "+++ ",
  "||",
  "| a | b |",
];

const keyNames = [
  ...new Set(
    Object.values(definitionTexts).flatMap((text) =>
      (JSON.parse(text) as { keys: { key: string }[] }).keys.map(({ key }) => key),
    ),
  ),
];
const often = [
  "Enter",
  "Backspace",
  "Delete",
  "Tab",
  "Shift-Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Shift-ArrowUp",
  "Shift-ArrowDown",
  "Escape",
  "Mod-a",
  "Mod-z",
  "Mod-Shift-z",
  "Mod-d",
];
const commandNames = Object.fromEntries(
  Object.entries(definitionTexts).map(([name, text]) => [
    name,
    Object.keys((JSON.parse(text) as { commands: object }).commands),
  ]),
);

class Content extends Generator {
  override text(): string {
    const { random } = this;
    const count = 1 + random.int(3);
    return Array.from({ length: count }, () => random.pick(words)).join("");
  }

  override attrs(type: NodeType | MarkType, valid = true) {
    const { random } = this;
    const attrs = super.attrs(type, valid);
    if (!attrs) return attrs;
    for (const name in attrs) attrs[name] = attributeValue(random, name);
    return attrs;
  }
}

// Tables and folds have the most to go wrong, and a random walk seldom gets to one.
function documentOf(content: Content): Node {
  const { random, schema } = content;
  const doc = content.doc();
  const { table, callout } = schema.nodes;
  const first = random.chance(0.25) ? table : random.chance(0.25) ? callout : undefined;
  if (!first) return doc;
  return doc.copy(doc.content.addToStart(content.node(first, 2 + random.int(2))));
}

const schemas = new Map<string, Schema>();
const schemaOf = (definition: string) => {
  const name = definition.split(" ")[0]!;
  let schema = schemas.get(name);
  if (!schema) {
    schema = readSchema(prosemirror, structuredClone(namedSchemas[name]!) as never);
    schemas.set(name, schema);
  }
  return schema;
};

// A fifth of the places are in the caret's own block (-1).
const at = (random: Random): At => [
  random.chance(0.2) ? -1 : random.int(40),
  random.weighted<() => number>([
    [3, () => 0],
    [4, () => -1],
    [5, () => random.int(24)],
  ])(),
];

function args(random: Random, name: string, content: Content): Json | undefined {
  const pos = () => random.int(80);
  const odd = () => random.pick<Json>([null, 1, "x", {}, [], true, -1, 2.5]);
  if (random.chance(0.04)) return odd();
  const given: { [name: string]: () => Json | undefined } = {
    heading: () => ({ level: random.pick<Json>([1, 2, 6, 7, 0, "2", 1.5]) }),
    setHeading: () => ({ level: 1 + random.int(6) }),
    setCodeBlock: () => ({ language: random.pick<Json>(["ts", null, "", 3]) }),
    link: () => ({ href: random.pick<Json>(["https://a.b", "", null, "page"]) }),
    insertImage: () => ({ src: random.pick<Json>(["a.png", "", null]), alt: "alt" }),
    turnInto: () => {
      const type = random.pick([
        "paragraph",
        "heading1",
        "heading2",
        "heading3",
        "bulletList",
        "orderedList",
        "taskList",
        "blockquote",
        "codeBlock",
        "callout",
        "toggle",
        "toggleHeading1",
        "toggleHeading2",
        "nothing",
      ]);
      const from = pos();
      if (random.chance(0.6)) return type;
      return {
        type,
        ...(random.chance(0.6) ? { range: { from, to: from + random.int(20) } } : {}),
      };
    },
    moveBlock: () => random.pick<Json>(["up", "down", { direction: "down" }]),
    lineAt: () => ({ pos: pos() }),
    extendBlocks: () => ({ pos: pos() }),
    setFold: () => ({ pos: pos(), open: random.chance(0.5) }),
    callout: () => ({ kind: "tip", title: "T", fold: random.pick<Json>(["+", "-", null, "open"]) }),
    setCallout: () => random.pick<Json>(["note", { kind: "danger", fold: "-" }]),
    insertTable: () => ({
      rows: random.int(5),
      [random.pick(["columns", "cols"])]: random.int(5),
      [random.pick(["header", "withHeaderRow"])]: random.chance(0.5),
    }),
    insertColumns: () => random.pick<Json>([2, 3, 9, 0, { count: 3 }]),
    insertSubPage: () => random.pick<Json>(["Title", { title: "x" }, 4]),
    insertWikiLink: () =>
      random.pick<Json>(["Page#Head", "Page|A", { target: "Page", alias: "A" }, "[[Page]]", ""]),
    insertEmbed: () => random.pick<Json>(["pic.png", { target: "Page", heading: "H" }]),
    insertEmbeds: () => ({ targets: random.pick<Json>([["a.png", "b.pdf"], ["", 3], [], "x"]) }),
    insertMathInline: () => random.pick<Json>(["x^2", { latex: "y" }, ""]),
    insertFootnoteReference: () => random.pick<Json>(["1", { label: "n" }]),
    directive: () => ({ name: "box", attrs: { a: 1 } }),
    respond: () => ({ id: `page${1 + random.int(2)}`, value: reference(random) }),
  };
  const own = given[name];
  if (own) return own();
  return random.chance(0.06) ? (content.text() as Json) : undefined;
}

const reference = (random: Random): Json =>
  random.pick<Json>([
    null,
    { type: "wikiLink", attrs: { target: "New page" } },
    { type: "wikiLink", attrs: { target: "New page", alias: "Named" } },
    { type: "text", text: "made" },
    { type: "paragraph" },
    { type: "nothing" },
  ]);

function operation(random: Random, definition: string, content: Content): PlumeOp {
  const intent = (type: string, more: { [name: string]: Json } = {}): PlumeOp => ({
    do: "intent",
    intent: { type, ...more },
    ...(random.chance(0.004) ? { stale: true } : {}),
  });
  const text = () => random.pick([content.text(), random.pick(typed), random.pick(typed)]);
  const direction = () => random.pick(["backward", "forward"]);
  return random.weighted<() => PlumeOp>([
    [22, () => ({ do: "type", text: text() })],
    [
      26,
      () => {
        const anchor = at(random);
        const kind = random.next();
        const near: At = [
          anchor[0] < 0 ? -1 : anchor[0] + random.int(3),
          random.pick([0, -1, anchor[1] + 1]),
        ];
        const head = kind < 0.55 ? anchor : kind < 0.8 ? near : at(random);
        return { do: "select", anchor, head, ...(random.chance(0.14) ? { blocks: true } : {}) };
      },
    ],
    [24, () => intent("key", { key: random.pick(random.chance(0.7) ? often : keyNames) })],
    [6, () => intent("split")],
    [3, () => intent("lineBreak")],
    [
      9,
      () =>
        intent("delete", {
          direction: direction(),
          unit: random.pick(["character", "character", "word", "line"]),
        }),
    ],
    [
      22,
      () => {
        const names = commandNames[definition]!;
        const turns = names.includes("turnInto") && random.chance(0.12);
        const name = turns ? "turnInto" : random.pick(names);
        const given = args(random, name, content);
        return {
          do: "command",
          name,
          ...(given === undefined ? {} : { args: given }),
          ...(random.chance(0.2) ? { block: random.int(60) } : {}),
        };
      },
    ],
    [
      7,
      () => {
        const texts = Array.from({ length: 1 + random.int(3) }, () =>
          random.pick(["k", "か", "かん", "漢", "é", "", "😀", "- ", "** "]),
        );
        return { do: "compose", texts, ...(random.chance(0.2) ? { open: true } : {}) };
      },
    ],
    [
      1,
      () => {
        // A block the view should not know: one long gone, or never made.
        const gone = { block: "b9z9", offset: 0 };
        return random.pick([
          () => intent("select", { anchor: gone, head: gone }),
          () => intent("edit", { from: gone, to: gone, text: "x", applied: false }),
          () => intent("event", { key: gone.block, name: "toggle" }),
          () => intent("command", { name: "bold", block: gone.block }),
        ])();
      },
    ],
    [1, () => ({ do: "compositionEnd" })],
    [
      6,
      () => ({
        do: "replace",
        from: at(random),
        to: random.pick([0, 1, 2, 5, 100]),
        text: random.pick(["", "", "x", text(), text(), "a\nb"]),
        ...(random.chance(0.3) ? { caret: random.int(20) } : {}),
        ...(random.chance(0.15) ? { extend: random.pick([-3, -1, 1, 4]) } : {}),
      }),
    ],
    [
      4,
      () => ({
        do: "ask",
        from: at(random),
        to: at(random),
        text: random.pick(["", "x", "a\nb\n\nc", text()]),
      }),
    ],
    [
      8,
      () => ({
        do: "event",
        name: random.pick(["toggle", "toggle", "unfold", "unfold", "editCell", "tap"]),
        block: random.chance(0.3) ? -1 : random.int(40),
        ...(random.chance(0.5) ? { container: random.int(4) } : {}),
        ...(random.chance(0.1) ? { offset: random.int(12) } : {}),
        ...(random.chance(0.4)
          ? { payload: { row: random.int(3), column: random.int(3), text: content.text() } }
          : {}),
      }),
    ],
    [
      5,
      () => {
        const anchor = at(random);
        const near = (): At =>
          random.chance(0.5) ? [Math.max(0, anchor[0]) + random.int(5), random.int(4)] : at(random);
        return {
          do: "copyPaste",
          anchor,
          head: near(),
          ...(random.chance(0.6) ? { into: near() } : {}),
        };
      },
    ],
    [
      6,
      () => {
        const plain = random.pick([
          content.text(),
          "one\ntwo",
          "a\n\nb\n\n\nc",
          "a\tb\nc\td",
          "https://a.b/c",
          "- x\n- y",
          "a\r\nb",
          "",
        ]);
        if (random.chance(0.6)) return intent("paste", { text: plain });
        const doc = documentOf(content);
        const [from, to] = [random.int(doc.content.size + 1), random.int(doc.content.size + 1)];
        const slice = doc.slice(Math.min(from, to), Math.max(from, to));
        const fragment = (random.chance(0.8) ? slice : slice.content).toJSON() as Json;
        return intent("paste", {
          ...(random.chance(0.5) ? { text: plain } : {}),
          fragment: fragment ?? { content: [] },
        });
      },
    ],
    [3, () => ({ do: "wait", ms: random.pick([100, 499, 500, 501, 2000]) })],
    [9, () => ({ do: "remote", seed: random.int(2 ** 31), undoable: random.chance(0.5) })],
    [1, () => ({ do: "remoteText", text: content.text() })],
    [
      8,
      () => {
        const kind = random.next();
        if (kind < 0.45) return { do: "find", ask: {}, of: at(random) };
        const ask = random.pick<Json>([
          { step: 1 },
          { step: 1 },
          { step: -1 },
          { query: "o" },
          { query: "" },
          { query: "HELLO" },
          { close: true },
          { close: true, select: true },
        ]);
        return { do: "find", ask };
      },
    ],
    [
      5,
      () => ({
        do: "decorate",
        group: random.pick(["threads", "presence", "syntax"]),
        seed: random.int(2 ** 31),
      }),
    ],
    [2, () => ({ do: "respond", value: reference(random) })],
    [
      5,
      () => ({
        do: "read",
        what: random.pick(["changes", "copy", "quote", "quote", "snapshot"] as const),
        ...(random.chance(0.6) ? { anchor: at(random), head: at(random) } : {}),
      }),
    ],
    [1, () => ({ do: "more", ...(random.chance(0.7) ? { count: random.int(6) } : {}) })],
  ])();
}

export function intentCase(seed: number, most = 16): PlumeCase {
  const random = new Random(seed);
  const definition = random.weighted([
    [3, "standard"],
    [3, "lydie"],
    [5, "hosted"],
    [2, "hosted objects"],
  ]);
  const content = new Content(random, schemaOf(definition));
  const doc = documentOf(content).toJSON() as Json;
  const ops: PlumeOp[] = [];
  for (let left = 1 + random.int(most); left > 0; left--) {
    // The same again, as a key held down.
    const last = ops[ops.length - 1];
    ops.push(last && random.chance(0.08) ? last : operation(random, definition, content));
    // The marker of a fold just made, which is open for the caret alone.
    if (last?.do === "type" && last.text.includes("]- ") && random.chance(0.3))
      ops.push({ do: "event", name: "toggle", block: -1, container: -1 });
  }
  return {
    definition,
    doc,
    open: {
      mac: random.chance(0.7),
      ...(random.chance(0.06) ? { editable: false } : {}),
      ...(random.chance(0.4) ? { placeholder: "Write" } : {}),
      ...(random.chance(0.1) ? { first: random.int(6) } : {}),
    },
    ops,
  };
}
