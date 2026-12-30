import { expect, test } from "bun:test";

import { schema as markdownSchema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { Session } from "@lydie/plume";
import { ReferenceView } from "@lydie/plume/testing";
import type { Schema } from "prosemirror-model";

import { expectInStep } from "../test/open";
import { lydieClipboard, lydiePreset } from "./index";
import type { LydiePresetOptions } from "./index";

const TABLES = ["object", "grid"] as const;

function open(schema: Schema, content: object[], options: LydiePresetOptions = {}) {
  const preset = lydiePreset(schema, {
    mac: true,
    ...(schema === hostedSchema ? { fold: "editor" as const } : {}),
    ...options,
  });
  const doc = { type: "doc", content };
  const session = new Session({ ...preset, ...lydieClipboard(schema), schema, doc, mac: true });
  return { session, view: new ReferenceView(session), definitions: preset.definitions };
}

test.each(TABLES)("a hosted page's blocks are drawn as a folder's are (tables: %s)", (tables) => {
  for (const [name, type] of Object.entries(hostedSchema.nodes)) {
    // Lines of a list, a table or columns come with it; an image is a block in one and in a line
    // in the other.
    if (!type.spec.group?.split(" ").includes("block") || name === "image") continue;
    const json = [type.createAndFill()!.toJSON() as object];
    const hosted = open(hostedSchema, json, { tables });
    const folder = open(markdownSchema, json, { tables });
    const drawn = ({ view }: typeof hosted) =>
      view.blocks.map(({ key: _key, containers, ...block }) => ({
        ...block,
        containers: containers.map(({ key: _own, ...container }) => container),
      }));
    expect({ name, blocks: drawn(hosted) }).toEqual({ name, blocks: drawn(folder) });
    expectInStep(hosted.session, hosted.view);
  }
});

test.each(TABLES)(
  "every object of the hosted schema has a view and a label (tables: %s)",
  (tables) => {
    const { definitions } = lydiePreset(hostedSchema, { tables, fold: "editor" });
    for (const type of Object.values(hostedSchema.nodes)) {
      if (type.isText || type.name === definitions.lineBreak || (!type.isAtom && !type.isInline))
        continue;
      const definition = definitions.blocks[type.name];
      expect({ name: type.name, tier: definition?.tier }).toEqual({
        name: type.name,
        tier: "atom",
      });
    }
  },
);

const text = (value: string) => ({ type: "text", text: value });
const p = (...content: object[]) => ({ type: "paragraph", content });
const image = { type: "image", attrs: { src: "https://a.co/i.png", alt: "Pic", title: null } };
const cell = (...content: object[]) => ({ type: "tableCell", content });
const table = (...cells: object[]) => ({
  type: "table",
  content: [{ type: "tableRow", content: cells }],
});

test("editCell leaves alone a cell holding what text cannot say", () => {
  const list = {
    type: "bulletList",
    content: [{ type: "listItem", content: [p(text("item"))] }],
  };
  const { session, view } = open(hostedSchema, [
    table(cell(p(text("a")), image), cell(list), cell(p(text("b")), p(text("c")))),
  ]);
  const before = session.state.doc.firstChild!;
  const edit = (column: number, value: string) =>
    view.send({
      type: "event",
      key: view.blocks[0]!.key,
      name: "editCell",
      payload: { row: 0, column, text: value },
    }).handled;
  expect(edit(0, "gone")).toBe(false);
  expect(edit(1, "gone")).toBe(false);
  expect(session.state.doc.firstChild!.eq(before)).toBe(true);
  // Its own text back is no change of shape: two paragraphs stay two.
  expect(edit(2, "b\nc")).toBe(true);
  expect(session.state.doc.firstChild!.eq(before)).toBe(true);
});

test("a pasted image ends the line it is in, whatever holds the line", () => {
  const { session, view } = open(hostedSchema, [p()]);
  view.send({
    type: "paste",
    text: "",
    html: '<h2>a <a href="https://a.co"><img src="https://a.co/i.png" alt="Pic"></a> b</h2><ul><li>c<img src="https://a.co/i.png" alt="Pic"></li></ul>',
  });
  const shape: string[] = [];
  session.state.doc.descendants((node, _pos, parent) => {
    if (node.isTextblock) shape.push(`${parent!.type.name}>${node.type.name}:${node.textContent}`);
    if (node.type.name === "image") shape.push(`${parent!.type.name}>image`);
  });
  expect(shape.slice(0, 5)).toEqual([
    "doc>heading:a",
    "doc>image",
    "doc>heading:b",
    "listItem>paragraph:c",
    "listItem>image",
  ]);
});

test("a table put in the place of selected cells has the caret in its first cell", () => {
  const cell = (value: string) => ({
    type: "tableCell",
    content: [{ type: "paragraph", content: [text(value)] }],
  });
  const row = (...cells: string[]) => ({ type: "tableRow", content: cells.map(cell) });
  const page = [{ type: "table", content: [row("a long text", "b"), row("c", "d")] }];
  for (let anchor = 0; anchor < 4; anchor++)
    for (let head = 0; head < 4; head++) {
      const { session, view } = open(hostedSchema, page, { tables: "grid" });
      const at = (index: number) => ({ block: view.blocks[index]!.key, offset: 0 });
      view.send({ type: "select", anchor: at(anchor), head: at(head) });
      const args = { rows: 2, columns: 2 };
      view.send({ type: "command", name: "insertTable", args });
      // Page, table, row, cell, and the same of the new one.
      const { $head } = session.state.selection;
      expect([$head.node(4).type.name, $head.index(4), $head.index(5)]).toEqual(["table", 0, 0]);
      expectInStep(session, view);
    }
});
