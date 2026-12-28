import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse, schema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import type { Update } from "@lydie/plume";
import { createCollabHost } from "@lydie/plume-yjs/host";
import type { YjsOutput } from "@lydie/plume-yjs/host";
import {
  bindingSuite,
  byClient,
  decodeBase64,
  Embedder,
  hostSuite,
  structure,
} from "@lydie/plume-yjs/testing";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { lydiePreset } from "./index";

const FIXTURES = join(import.meta.dir, "../../markdown/fixtures/ofm");
const docs = Object.fromEntries(
  readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".md"))
    .map((name) => [name.slice(0, -3), parse(readFileSync(join(FIXTURES, name), "utf8")).doc]),
);
const preset = lydiePreset(schema, { mac: true, tables: "grid", fold: "editor" });
const setup = {
  schema,
  preset: lydiePreset(schema, { mac: true }),
  grid: preset,
  parse,
  docs,
  edited: ["lists", "callouts", "obsidian-note", "columns", "headings"],
};

bindingSuite(setup);
hostSuite(setup);

function markdown(text: string) {
  const app = new Y.Doc();
  prosemirrorToYXmlFragment(parse(text).doc, app.getXmlFragment("default"));
  return app;
}
const open = (app: Y.Doc) => new Embedder(createCollabHost({ schema, preset }), app);
const content = (doc: Y.Doc) => structure(doc.getXmlFragment("default"));
const texts = (embedder: Embedder) => embedder.view.blocks.map((block) => block.text);
const caretIn = (embedder: Embedder, text: string, offset: number) => {
  const block = embedder.view.blocks.find((shown) => shown.text === text)!.key;
  embedder.view.send({ type: "select", anchor: { block, offset }, head: { block, offset } });
};
const element = (
  name: string,
  attrs: Record<string, unknown>,
  ...children: (Y.XmlElement | Y.XmlText)[]
) => {
  const made = new Y.XmlElement(name);
  for (const key in attrs) made.setAttribute(key, attrs[key] as string);
  made.insert(0, children);
  return made;
};

test("a page as the web editor writes it is edited with the hosted schema, and only read with Markdown's", () => {
  const app = markdown("before\n\n| A |\n| --- |\n| c |\n");
  const fragment = app.getXmlFragment("default");
  fragment.insert(1, [element("image", { src: "https://a.co/i.png" })]);
  const table = fragment.get(2) as Y.XmlElement;
  const last = (table.get(1) as Y.XmlElement).get(0) as Y.XmlElement;
  last.insert(1, [element("paragraph", {}, new Y.XmlText("second"))]);
  expect(open(app).opened.editable).toBe(false);

  const using = lydiePreset(hostedSchema, { mac: true, tables: "grid", fold: "editor" });
  const engine = new Embedder(createCollabHost({ schema: hostedSchema, preset: using }), app);
  expect(engine.opened.reason).toBeNull();
  caretIn(engine, "second", 6);
  engine.view.type("!");
  caretIn(engine, "before", 0);
  engine.view.type("Is ");
  expect(engine.differences()).toBeNull();
  expect(texts(engine).filter(Boolean)).toEqual(["Is before", "\uFFFC", "A", "c", "second!"]);
  expect(JSON.stringify(content(app))).toContain("https://a.co/i.png");
});

test("two people type in an empty cell, one turns its line into a list, and the list comes first", () => {
  const using = lydiePreset(hostedSchema, { mac: true, tables: "grid", fold: "editor" });
  const app = markdown("|  | b |\n| --- | --- |\n| c | d |\n\nend\n");
  const copy = () => {
    const made = new Y.Doc();
    Y.applyUpdate(made, Y.encodeStateAsUpdate(app));
    return new Embedder(createCollabHost({ schema: hostedSchema, preset: using }), made);
  };
  const receive = (engine: Embedder, updates: string[]) =>
    engine.receive(engine.host.applyUpdates(engine.id, JSON.stringify(updates)));
  const reader = copy();
  const both = [copy(), copy()].map((engine) => {
    caretIn(engine, "", 0);
    engine.view.type("a");
    return engine;
  });
  const [typist, turner] = byClient(both) as [Embedder, Embedder];
  receive(turner, typist.sent);
  turner.view.send({ type: "key", key: "Mod-Shift-8" });

  receive(reader, turner.sent);
  expect(reader.last).toMatchObject({ gap: true, editable: true, reason: null });
  receive(reader, typist.sent);
  expect(reader.last).toMatchObject({ gap: false, editable: true, reason: null });
  expect(texts(reader)).toEqual(texts(turner));
  expect(texts(reader)[0]).toBe("aa");
  expect(reader.sent).toEqual([]);
});

test("a fold a find opened, then gone into, opens for everyone, and undo leaves it", () => {
  const app = markdown("a\n\n> [!note]- Closed\n> hidden\n\nend\n");
  const engine = open(app);
  const { host, id } = engine;
  const callout = () => app.getXmlFragment("default").get(1) as Y.XmlElement;
  const quiet = JSON.parse(host.find(id, JSON.stringify({ query: "hidden" }))) as YjsOutput;
  expect(quiet.yjs).toEqual([]);
  const chosen = JSON.parse(
    host.find(id, JSON.stringify({ close: true, select: true })),
  ) as Update & YjsOutput;
  expect(chosen.yjs).toHaveLength(1);
  for (const update of chosen.yjs) Y.applyUpdate(app, decodeBase64(update));
  expect(callout().getAttribute("fold")).toBe("+");
  expect(chosen.format.canUndo).toBe(false);
});

describe("a block and its duplicate, which are one node object in the editor", () => {
  const twins = () => {
    const app = markdown("same\n\nend\n");
    const engine = open(app);
    caretIn(engine, "same", 4);
    engine.view.send({ type: "key", key: "Mod-d" });
    expect(texts(engine).filter(Boolean)).toEqual(["same", "same", "end"]);
    return { app, engine };
  };
  const typeIn = (engine: Embedder, index: number, text: string) => {
    const block = engine.view.blocks[index]!.key;
    const at = { block, offset: 4 };
    engine.view.send({ type: "select", anchor: at, head: at });
    if (text) engine.view.type(text);
  };
  const shared = (app: Y.Doc) => texts(open(app)).filter(Boolean);

  test.each([0, 1])("a caret in copy %d is there after someone else writes above", (index) => {
    const { app, engine } = twins();
    typeIn(engine, index, "");
    const { block } = engine.view.selection!.head;
    const above = new Y.XmlElement("paragraph");
    above.insert(0, [new Y.XmlText("above")]);
    app.getXmlFragment("default").insert(0, [above]);
    expect(engine.view.selection!.head).toEqual({ block, offset: 4 });
    expect(engine.view.blocks.findIndex(({ key }) => key === block)).toBe(index + 1);
  });

  test.each([0, 1])("words typed in copy %d are written to that one", (index) => {
    const { app, engine } = twins();
    typeIn(engine, index, "!");
    const wanted = ["same", "same", "end"].map((text, at) => (at === index ? "same!" : text));
    expect(texts(engine).filter(Boolean)).toEqual(wanted);
    expect(shared(app)).toEqual(wanted);
  });

  test.each([0, 1])("someone else's words in copy %d are shown in that one", (index) => {
    const { app, engine } = twins();
    const lines: Y.XmlText[] = [];
    const visit = (type: Y.XmlFragment) => {
      for (const child of type.toArray())
        if (child instanceof Y.XmlText) lines.push(child);
        else visit(child as Y.XmlElement);
    };
    visit(app.getXmlFragment("default"));
    lines[index]!.insert(4, "!");
    const wanted = ["same", "same", "end"].map((text, at) => (at === index ? "same!" : text));
    expect(shared(app)).toEqual(wanted);
    expect(texts(engine).filter(Boolean)).toEqual(wanted);
  });
});

// The rooms where someone asks for a callout or a directive with nothing for its attributes.
test.each([
  ["setCallout", null],
  ["setCallout", { kind: null, title: null, fold: null }],
  ["setDirective", null],
  ["setDirective", { name: null, attrs: null }],
])("%s with %j is the same for everyone", (name, args) => {
  const app = markdown("one\n\ntwo\n");
  const engine = open(app);
  caretIn(engine, "one", 1);
  engine.view.send({ type: "command", name, args });
  const documentOf = ({ host, id }: Embedder) => JSON.parse(host.document(id)) as unknown;
  expect(documentOf(open(app))).toEqual(documentOf(engine));
  expect(JSON.stringify(documentOf(engine))).not.toContain('"kind":null');
  expect(engine.differences()).toBeNull();
});

test("in a line with a formula too, a caret is on the edge of a character and a match on the formula", () => {
  const app = markdown("a $x👧y$ e👧 b\n");
  const engine = open(app);
  expect(texts(engine)[0]).toBe("a \uFFFC e👧 b");
  const line = app.getXmlFragment("default").get(0) as Y.XmlElement;
  const after = line.toArray().at(-1) as Y.XmlText;
  caretIn(engine, texts(engine)[0]!, 5);
  after.insert(2, "\u0301");
  expect(texts(engine)[0]).toBe("a \uFFFC e\u0301👧 b");
  expect(engine.view.selection!.head.offset).toBe(6);
  engine.receive(engine.host.find(engine.id, JSON.stringify({ query: "y" })));
  expect(engine.view.blocks[0]!.decorations).toMatchObject([{ from: 2, to: 3 }]);
});
