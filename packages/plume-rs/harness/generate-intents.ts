import type { MarkType, Node, NodeType, Schema } from "prosemirror-model";

import { attributeValue } from "./attributes";
import { prosemirror } from "./engine";
import { Generator } from "./generate";
import { randomHTML } from "./generate-html";
import type { At, PlumeCase, PlumeOp } from "./intents";
import { definitionTexts } from "./plume";
import { mixSeed, Random } from "./random";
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
  "👍🏽",
  "🇩🇰🇸🇪",
  "1\ufe0f\u20e3",
  "❤️‍🔥",
  "각\u11a8",
  "\u1112\u1161",
  "\u0301",
  "\u200d👧",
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

export class Content extends Generator {
  override text(): string {
    const { random } = this;
    if (random.chance(0.05)) return written(random);
    const count = 1 + random.int(3);
    return Array.from({ length: count }, () => random.pick(words)).join("");
  }

  override attrs(type: NodeType | MarkType, valid = true) {
    const { random } = this;
    const attrs = super.attrs(type, valid);
    if (!attrs) return attrs;
    // Broken ones lack some or have others, but each is of the kind the definitions expect (README, "What
    // is compared less strictly").
    const own = type.spec.attrs ?? {};
    for (const name in attrs)
      if (valid || Object.hasOwn(own, name)) attrs[name] = attributeValue(random, name);
    return attrs;
  }
}

// Tables and folds have the most to go wrong, and a random walk seldom gets to one.
export function documentOf(content: Content): Node {
  const { random, schema } = content;
  const doc = content.doc();
  const { table, callout, blockquote, horizontalRule } = schema.nodes;
  // With a divider after it, nothing is left to type in once all of it is gone.
  const held = random.chance(0.06) && random.pick([callout, blockquote]);
  if (held && horizontalRule) {
    const line = () => schema.nodes.paragraph!.create(null, schema.text(random.pick(["a", "bc"])));
    const { bulletList, listItem } = schema.nodes;
    // Only lines of two depths go with what holds them.
    const list = bulletList!.create(null, listItem!.create(null, line()));
    const lines = random.pick([
      [list, line()],
      [list, line()],
      [line(), list],
      [line(), line()],
    ]);
    const parts = [held.create(null, lines), horizontalRule.create()];
    return doc.copy(doc.content.addToStart(parts[1]!).addToStart(parts[0]!));
  }
  const first = random.chance(0.25) ? table : random.chance(0.25) ? callout : undefined;
  if (!first) return doc;
  return doc.copy(doc.content.addToStart(content.node(first, 2 + random.int(2))));
}

const schemas = new Map<string, Schema>();
export const schemaOf = (definition: string) => {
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

// Content of another version or another app: nodes, marks and depths this schema does not have, or not
// there.
function foreign(random: Random, fragment: Json): Json {
  const names = ["paragraph", "listItem", "taskItem", "bulletList", "tableRow", "tableCell"];
  const others = ["text", "doc", "heading", "column", "embed", "hardBreak", "later", "image"];
  const change = (value: Json): Json => {
    if (Array.isArray(value)) {
      const items = value.map(change);
      if (random.chance(0.06)) items.splice(random.int(items.length + 1), 0, odd());
      if (random.chance(0.04)) items.splice(random.int(items.length + 1), 1);
      return items;
    }
    if (typeof value !== "object" || value === null) return value;
    const own: { [name: string]: Json } = {};
    for (const name in value) own[name] = change(value[name]!);
    if (typeof own.type === "string" && random.chance(0.1))
      own.type = random.pick([...names, ...others]);
    if ("content" in own && random.chance(0.03)) delete own.content;
    if (random.chance(0.03)) own.marks = [{ type: random.pick(["bold", "link", "nothing"]) }];
    if (random.chance(0.02)) own.attrs = random.pick<Json>([null, 3, { extra: 1 }, []]);
    return own;
  };
  const odd = (): Json =>
    random.pick<Json>([
      null,
      3,
      { type: "text", text: "loose" },
      { type: "text", text: "" },
      { type: "text", text: "b", marks: [{ type: "bold" }] },
      { type: random.pick(names) },
      { type: random.pick(names), content: [{ type: "text", text: "in" }] },
      { type: random.pick(others), content: [{ type: "paragraph" }] },
      { content: [{ type: "text", text: "no type" }] },
    ]);
  const made = change(fragment ?? []);
  if (Array.isArray(made) || typeof made !== "object" || made === null || !random.chance(0.4))
    return made;
  return { ...made, openStart: random.int(5) - 1, openEnd: random.pick([0, 1, 9, 1.5]) };
}

// Addresses, what only looks like one, and marks as Markdown writes them, in a line.
function written(random: Random): string {
  const parts = [
    "https://a.b/c_(d)",
    "HTTP://A.com.",
    "ftp://x",
    "mailto:a@b.co",
    "mailto:.",
    "www.a.com/x?y#z",
    "a.co-b",
    "a.b-c.dev:80/x)",
    "(b.app)",
    "a.notld/x.com",
    "me+x@mail.co.uk,",
    "me@nowhere",
    "über.de",
    "localhost:3000/a",
    "e.g.",
    "1.2",
    "file.md",
    "**bold**",
    "__b__",
    "*it*",
    "_it_",
    "~~s~~",
    "`c**d**`",
    "==h _i_==",
    "** a**",
    "word",
    "漢字",
    "😀",
  ];
  const count = 1 + random.int(4);
  return Array.from({ length: count }, () => random.pick(parts)).join(
    random.pick([" ", " ", "", "\n"]),
  );
}

export function operation(random: Random, definition: string, content: Content): PlumeOp {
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
          random.pick(["k", "か", "かん", "漢", "é", "", "😀", "하", "한", "\u0301", "- ", "** "]),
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
          ...(random.chance(0.4) ? { html: true as const } : {}),
        };
      },
    ],
    [
      9,
      () => {
        const plain = random.pick([
          content.text(),
          "one\ntwo",
          "a\n\nb\n\n\nc",
          "a\tb\nc\td",
          "https://a.b/c",
          written(random),
          written(random),
          "- x\n- y",
          "a\r\nb",
          "",
        ]);
        if (random.chance(0.3))
          return intent("paste", {
            ...(random.chance(0.7) ? { text: plain } : {}),
            html: randomHTML(random),
          });
        if (random.chance(0.6)) return intent("paste", { text: plain });
        const doc = documentOf(content);
        const [from, to] = [random.int(doc.content.size + 1), random.int(doc.content.size + 1)];
        const slice = doc.slice(Math.min(from, to), Math.max(from, to));
        const fragment = (random.chance(0.8) ? slice : slice.content).toJSON() as Json;
        return intent("paste", {
          ...(random.chance(0.5) ? { text: plain } : {}),
          fragment: random.chance(0.5) ? foreign(random, fragment) : (fragment ?? { content: [] }),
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
          { query: "e" },
          { query: "👩" },
          { query: "🇰🇸" },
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

// What takes several steps in a row to get to, which a random walk seldom does.
export function scene(random: Random, content: Content): PlumeOp[] {
  const key = (name: string): PlumeOp => ({ do: "intent", intent: { type: "key", key: name } });
  const select = (blocks: boolean): PlumeOp => {
    const anchor = at(random);
    const head: At = [Math.max(0, anchor[0]) + random.int(4), random.pick([0, -1, 1])];
    return { do: "select", anchor, head, ...(blocks ? { blocks } : {}) };
  };
  const type = (text: string): PlumeOp => ({ do: "type", text });
  const split: PlumeOp = { do: "intent", intent: { type: "split" } };
  return random.pick<() => PlumeOp[]>([
    // The whole page, or all of what the caret is in.
    () => [
      ...(random.chance(0.4)
        ? [{ do: "command", name: "selectAll" } as const]
        : Array.from({ length: 1 + random.int(4) }, () => key("Mod-a"))),
      random.pick<PlumeOp>([type("x"), type(content.text()), split, key("Enter")]),
    ],
    () => [
      select(random.chance(0.5)),
      ...Array.from({ length: 1 + random.int(2) }, (): PlumeOp => ({
        do: "command",
        name: "moveBlock",
        args: { direction: random.pick(["up", "down"]) },
      })),
      { do: "read", what: "changes" },
    ],
    // Items of several depths as blocks, nested and lifted.
    () => [
      split,
      type("- "),
      ...Array.from({ length: 2 + random.int(3) }, () => [
        type(random.pick(["a", "b"])),
        split,
        ...random.some([key("Tab"), key("Shift-Tab")], 0.4),
      ]).flat(),
      type("c"),
      { do: "select", anchor: [-1, 0], head: [random.int(40), 0], blocks: true },
      ...random.some([key("Shift-ArrowUp"), key("Shift-ArrowUp"), key("Shift-Tab")], 0.5),
      key(random.pick(["Tab", "Shift-Tab"])),
      type("x"),
    ],
    // An address typed, and what ends its word.
    () => {
      const ends = [type(" "), type(" "), type("\u3000"), split, key("Enter"), key("Shift-Enter")];
      const more = [type("x"), key("Backspace"), key("Mod-z"), type(" ")];
      return [
        ...(random.chance(0.5) ? [split] : []),
        type(random.pick(["", "(", "[", "see ", "**b** "]) + written(random)),
        random.pick(ends),
        ...random.some(more, 0.4),
      ];
    },
    // A fold closed around the caret.
    () => [
      split,
      type(random.pick(["> [!note]+ ", "[!tip]- ", ">>> ", "+++ "])),
      type("x"),
      ...(random.chance(0.5) ? [split, type("y")] : []),
      { do: "event", name: "toggle", block: -1, container: random.pick([-1, 0, 1, 2]) },
      type("z"),
    ],
    // A space again at the end of an address that is a link.
    () => {
      const back: PlumeOp = {
        do: "intent",
        intent: { type: "delete", direction: "backward", unit: "character" },
      };
      return [split, type("https://a.bc x"), back, back, type(" ")];
    },
    // A heading into a line of something else.
    () => {
      const heading: Json = {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Head" }],
      };
      const open = random.int(2);
      const fragment: Json = { content: [heading], openStart: open, openEnd: open };
      const into = random.chance(0.5) ? [split, type(random.pick(["- ", "> ", "[] "]))] : [];
      return [...into, select(false), { do: "intent", intent: { type: "paste", fragment } }];
    },
  ])();
}

// The last items of a list go, or all of them, and what comes after holds no line.
function listEndCase(random: Random, definition: string): PlumeCase {
  const line = (): Json => ({ type: "paragraph", content: [{ type: "text", text: "ab" }] });
  const { nodes } = schemaOf(definition);
  const kinds = ["bulletList", "orderedList", "taskList"].filter((name) => nodes[name]);
  const list = (deep: boolean): Json => {
    const type = random.pick(kinds);
    const item = (): Json => ({
      type: type === "taskList" ? "taskItem" : "listItem",
      content: deep && random.chance(0.4) ? [line(), list(false)] : [line()],
    });
    return { type, content: Array.from({ length: 1 + random.int(3) }, item) };
  };
  const own = list(true);
  const held: Json = random.chance(0.3) ? { type: "blockquote", content: [own] } : own;
  const after = random.pick(["horizontalRule", "image"].filter((name) => nodes[name]));
  const first = random.int(4);
  return {
    definition,
    doc: { type: "doc", content: [held, { type: after }] },
    open: { mac: true },
    ops: [
      { do: "select", anchor: [first, 0], head: [first + random.int(4), -1] },
      random.pick<PlumeOp>([
        { do: "intent", intent: { type: "split" } },
        { do: "intent", intent: { type: "key", key: "Enter" } },
      ]),
      { do: "type", text: "x" },
      { do: "intent", intent: { type: "key", key: "Mod-z" } },
    ],
  };
}

export function intentCase(seed: number, most = 16): PlumeCase {
  const random = new Random(seed);
  const definition = random.weighted([
    [3, "standard"],
    [3, "lydie"],
    [5, "hosted"],
    [2, "hosted objects"],
    [1, "lydie linked"],
  ]);
  // By a source of its own, so that every other seed gives what it gave.
  const rare = new Random(mixSeed(seed, 1));
  if (rare.chance(0.015)) return listEndCase(rare, definition);
  const content = new Content(random, schemaOf(definition));
  const doc = random.chance(0.03) ? content.brokenDoc() : (documentOf(content).toJSON() as Json);
  const ops: PlumeOp[] = [];
  const after = (doc as { content?: { type?: string }[] }).content?.[1]?.type;
  // All of the first container, and then a line in its place.
  if (after === "horizontalRule" && random.chance(0.4))
    ops.push(
      { do: "select", anchor: [0, 0], head: [random.int(3), -1] },
      random.pick<PlumeOp>([
        { do: "intent", intent: { type: "split" } },
        { do: "intent", intent: { type: "key", key: "Enter" } },
        { do: "type", text: "x" },
      ]),
    );
  for (let left = 1 + random.int(most); left > 0; left--) {
    // The same again, as a key held down.
    const last = ops[ops.length - 1];
    if (random.chance(0.05)) ops.push(...scene(random, content));
    else ops.push(last && random.chance(0.08) ? last : operation(random, definition, content));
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
