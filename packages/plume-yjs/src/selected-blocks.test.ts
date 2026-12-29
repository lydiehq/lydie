// Whole blocks and cells selected while someone else changes the page.
import { afterEach, expect, test } from "bun:test";

import { standardPreset } from "@lydie/plume";
import { testSchema as schema } from "@lydie/plume/testing/schema";
import * as Y from "yjs";

import { collaborate } from "./index";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const CONFIG = {
  ...standardPreset(schema, { mac: true, tables: "grid" }),
  schema,
  mac: true,
};

type Child = Y.XmlElement | string;
const element = (name: string, ...children: Child[]) => {
  const made = new Y.XmlElement(name);
  made.insert(
    0,
    children.map((child) => (typeof child === "string" ? new Y.XmlText(child) : child)),
  );
  return made;
};
const line = (text = "") => (text ? element("paragraph", text) : element("paragraph"));
const lines = (...texts: string[]) => texts.map(line);

function shared(...blocks: Y.XmlElement[]) {
  const theirs = new Y.Doc();
  const page = theirs.getXmlFragment("default");
  page.insert(0, blocks);
  const mine = new Y.Doc();
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
  mine.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "theirs") Y.applyUpdate(theirs, update, "mine");
  });
  theirs.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "mine") Y.applyUpdate(mine, update, "theirs");
  });
  const { session, binding } = collaborate(CONFIG, mine.getXmlFragment("default"), { onFit() {} });
  cleanups.push(() => binding.destroy());
  session.snapshot();
  const pointAt = (text: string) => ({
    block: session.blocks.find((block) => block.text === text)!.key,
    offset: 0,
  });
  const select = (anchor: string, head = anchor) =>
    session.dispatch({
      type: "select",
      anchor: pointAt(anchor),
      head: pointAt(head),
      blocks: true,
    });
  const key = (name: string) => session.dispatch({ type: "key", key: name });
  const texts = () => session.blocks.map(({ text }) => text);
  // What is selected, by the view's own words for it.
  const selected = () => {
    const { selection } = session.snapshot();
    const [from, to] = [selection!.anchor, selection!.head].map(({ block }) =>
      session.blocks.findIndex(({ key }) => key === block),
    ) as [number, number];
    const kind = selection!.blocks ? "blocks" : selection!.cells ? "cells" : "text";
    return [kind, session.blocks[from]!.text, session.blocks[to]!.text];
  };
  return { page, session, select, pointAt, key, texts, selected };
}

const at = (page: Y.XmlFragment, ...path: number[]) =>
  path.reduce<Y.XmlFragment>((holder, index) => holder.get(index) as Y.XmlElement, page);
const write = (holder: Y.XmlFragment, offset: number, text: string) =>
  (holder.get(0) as unknown as Y.XmlText).insert(offset, text);

test.each([
  ["in another line", 3, "D!"],
  ["in the first of them", 1, "B!"],
  ["in the last", 2, "C!"],
] as const)("selected blocks stay so when someone types %s", (_where, index) => {
  for (const [anchor, head] of [
    ["B", "C"],
    ["C", "B"],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D"));
    select(anchor, head);
    write(at(page, index), 1, "!");
    const now = (text: string) => (index === "ABCD".indexOf(text) ? `${text}!` : text);
    expect(selected()).toEqual(["blocks", now(anchor), now(head)]);
    key("Backspace");
    expect(texts().filter(Boolean)).toEqual(["A", now("D")]);
    expect(page.toString()).not.toMatch(/[BC]/);
  }
});

test("one selected block goes whole after someone typed elsewhere, or in it", () => {
  for (const [index, left] of [
    [0, ["A!", "C"]],
    [1, ["A", "C"]],
  ] as const) {
    const { page, select, key, texts, selected } = shared(...lines("A", "B", "C"));
    select("B");
    write(at(page, index), 1, "!");
    expect(selected()[0]).toBe("blocks");
    key("Backspace");
    expect(texts()).toEqual([...left]);
  }
});

test("selected blocks someone deletes some of are what is left of them, or a caret where they were", () => {
  const { page, select, key, texts, selected } = shared(...lines("A", "B", "C", "D", "E"));
  select("B", "D");
  page.delete(1, 1);
  expect(selected()).toEqual(["blocks", "C", "D"]);
  page.delete(2, 1);
  expect(selected()).toEqual(["blocks", "C", "C"]);
  page.delete(1, 1);
  expect(selected()).toEqual(["text", "E", "E"]);
  key("Backspace");
  expect(texts()).toEqual(["AE"]);
});

test("selected items of a list, and a block in a quote, stay so", () => {
  const { page, select, selected } = shared(
    element("bulletList", ...lines("A", "B", "C").map((own) => element("listItem", own))),
    element("blockquote", ...lines("D", "E")),
    line("F"),
  );
  select("A", "B");
  write(at(page, 2), 0, "!");
  expect(selected()).toEqual(["blocks", "A", "B"]);
  page.insert(0, [line("new")]);
  expect(selected()).toEqual(["blocks", "A", "B"]);
  select("E");
  write(at(page, 2, 0), 0, "!");
  expect(selected()).toEqual(["blocks", "E", "E"]);
});

test("a selected block goes where someone moves it", () => {
  const { page, select, selected } = shared(line("top"), element("blockquote", ...lines("A", "B")));
  select("B");
  // As y-prosemirror may write it: the lines stay, and each has the other's words.
  page.doc!.transact(() => {
    for (const [index, text] of ["B", "A"].entries()) {
      const own = at(page, 1, index).get(0) as unknown as Y.XmlText;
      own.delete(0, own.length);
      own.insert(0, text);
    }
  });
  expect(selected()).toEqual(["blocks", "B", "B"]);
});

test("the line shown in an emptied quote stays selected", () => {
  const { page, select, selected } = shared(element("blockquote", line("A")), line("end"));
  at(page, 0).delete(0, 1);
  select("");
  write(at(page, 1), 0, "!");
  expect(selected()).toEqual(["blocks", "", ""]);
});

const table = () =>
  element(
    "table",
    ...[
      ["a", "b", "c"],
      ["d", "e", "f"],
      ["g", "h", "i"],
    ].map((row) => element("tableRow", ...row.map((text) => element("tableCell", line(text))))),
  );

test("selected cells stay so when someone types, and are what is left when a row goes", () => {
  for (const [from, to, left] of [
    ["d", "h", ["g", "h"]],
    ["h", "d", ["h", "g"]],
  ] as const) {
    const { page, session, pointAt, key, texts, selected } = shared(table(), line("end"));
    session.dispatch({ type: "select", anchor: pointAt(from), head: pointAt(to) });
    expect(selected()).toEqual(["cells", from, to]);
    write(at(page, 1), 0, "!");
    write(at(page, 0, 0, 0, 0), 0, "!");
    expect(selected()).toEqual(["cells", from, to]);
    write(at(page, 0, 1, 1, 0), 1, "!");
    expect(selected()).toEqual(["cells", from, to]);
    at(page, 0).delete(1, 1);
    expect(selected()).toEqual(["cells", ...left]);
    key("Backspace");
    expect(texts().slice(0, 6)).toEqual(["!a", "b", "c", "", "", "i"]);
  }
});

test("a selected object someone deletes does not leave the next one selected", () => {
  const { page, session, selected } = shared(
    line("A"),
    element("horizontalRule"),
    element("horizontalRule"),
    line("B"),
  );
  const [, first] = session.blocks;
  const point = { block: first!.key, offset: 0 };
  session.dispatch({ type: "select", anchor: point, head: { ...point, offset: 1 } });
  expect(session.state.selection.toJSON()).toMatchObject({ type: "node" });
  page.delete(1, 1);
  expect(selected()).toEqual(["text", "B", "B"]);
});

test("undo selects again the blocks it brings back", () => {
  const { select, key, texts, selected } = shared(...lines("A", "B", "C", "D"));
  select("B", "C");
  key("Backspace");
  expect(texts()).not.toContain("B");
  key("Mod-z");
  expect(texts()).toEqual(["A", "B", "C", "D"]);
  expect(selected()).toEqual(["blocks", "B", "C"]);
});
