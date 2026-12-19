import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expectInStep, open } from "../test/open";

const FIXTURES = join(import.meta.dir, "../../markdown/fixtures/ofm");

test("typing the view already shows needs no patch", () => {
  const { session, view, caret } = open("hello\n");
  caret(0, 5);
  const update = view.type("!");
  expect(update.patches).toEqual([]);
  expect(session.state.doc.textContent).toBe("hello!");
  expect(update.selection?.head.offset).toBe(6);
});

test("typing inside a list item or bold text sends nothing to its neighbours", () => {
  const { session, view, caret } = open("- **one**\n- two\n- three\n");
  caret(0, 3);
  expect(view.type("s").patches).toEqual([]);
  expect(view.blocks[0]!.runs).toEqual([{ from: 0, to: 4, marks: [{ type: "bold" }] }]);
  const split = view.send({ type: "split" });
  expect(split.patches.map((patch) => patch.type)).toEqual(["splice"]);
  expectInStep(session, view);
});

test("an input rule turns the typed text into a list item", () => {
  const { session, view, caret } = open("x\n\n\n");
  caret(0, 0);
  view.send({
    type: "edit",
    from: view.selection!.anchor,
    to: { ...view.selection!.anchor, offset: 1 },
    text: "",
    applied: false,
  });
  view.type("-");
  view.type(" ");
  expect(view.blocks[0]!.text).toBe("");
  expect(view.blocks[0]!.containers.map((container) => container.type)).toEqual([
    "bulletList",
    "listItem",
  ]);
  expectInStep(session, view);
});

test("Return splits a block and Backspace at its start joins it back", () => {
  const { session, view, caret } = open("helloworld\n");
  const key = view.blocks[0]!.key;
  caret(0, 5);
  view.send({ type: "split" });
  expect(view.blocks.map((block) => block.text)).toEqual(["hello", "world"]);
  expect(view.blocks[0]!.key).toBe(key);
  expect(view.selection!.head).toEqual({ block: view.blocks[1]!.key, offset: 0 });
  view.send({ type: "delete", direction: "backward", unit: "character" });
  expect(view.blocks.map((block) => block.text)).toEqual(["helloworld"]);
  expect(view.selection!.head).toEqual({ block: key, offset: 5 });
  expectInStep(session, view);
});

test("bold switched on before typing arrives as formatting, never as text", () => {
  const { session, view, caret } = open("ab\n");
  caret(0, 2);
  expect(view.send({ type: "key", key: "Mod-b" }).format.marks).toEqual(["bold"]);
  const update = view.type("x");
  expect(update.patches).toHaveLength(1);
  const patch = update.patches[0]!;
  expect(patch.type === "update" && patch.text).toBeUndefined();
  expect(view.blocks[0]!.runs).toEqual([{ from: 2, to: 3, marks: [{ type: "bold" }] }]);
  expectInStep(session, view);
});

test("an edit the view made across blocks gets those blocks back whole", () => {
  const { session, view, at } = open("one\n\ntwo\n\nthree\n");
  const [first, second] = view.blocks;
  const update = view.send({ type: "edit", from: at(0, 2), to: at(1, 1), text: "", applied: true });
  expect(update.patches).toEqual([
    { type: "update", block: session.blocks[0]!, whole: true },
    { type: "splice", after: first!.key, remove: [second!.key], insert: [] },
  ]);
  expect(view.blocks.map((block) => block.text)).toEqual(["onwo", "three"]);
  expectInStep(session, view);
});

test("an intent from an older revision gets the whole document, and is not applied", () => {
  const { session, view, at } = open("one\n");
  session.transact(session.state.tr.insertText("zero ", 1));
  const update = session.dispatch({
    type: "edit",
    from: at(0, 3),
    to: at(0, 3),
    text: "!",
    applied: true,
    rev: view.rev - 1,
  });
  expect(update.reset?.map((block) => block.text)).toEqual(["zero one"]);
  expect(session.state.doc.textContent).toBe("zero one");
});

test("input rules wait for a composition to end", () => {
  const { session, view, caret } = open("# x\n");
  view.send({ type: "command", name: "paragraph" });
  caret(0, 0);
  view.type("#", undefined, undefined, true);
  const typing = view.type(" ", undefined, undefined, true);
  expect(typing.composing).toEqual({ block: view.blocks[0]!.key, from: 1, to: 2 });
  expect(view.blocks[0]!.type).toBe("paragraph");
  const key = view.blocks[0]!.key;
  view.send({ type: "compositionEnd" });
  expect(view.blocks[0]!.key).toBe(key);
  expect(view.blocks[0]!.type).toBe("heading");
  expect(view.blocks[0]!.text).toBe("x");
  expectInStep(session, view);
});

test("a new item renumbers the ones after it without touching their text", () => {
  const { session, view, caret } = open("1. a\n2. b\n");
  const last = view.blocks[1]!.key;
  caret(0, 1);
  const update = view.send({ type: "split" });
  const renumbered = update.patches.find(
    (patch) => patch.type === "update" && patch.block.key === last,
  );
  expect(renumbered).toEqual({ type: "update", block: session.blocks[2]! });
  expect(view.blocks.map((block) => block.containers[1]!.style.marker)).toEqual([
    { kind: "number", value: 1 },
    { kind: "number", value: 2 },
    { kind: "number", value: 3 },
  ]);
  expectInStep(session, view);
});

test("tapping a checkbox ticks its task", () => {
  const { session, view } = open("- [ ] buy milk\n");
  const item = view.blocks[0]!.containers[1]!;
  view.send({ type: "event", key: item.key, name: "toggle" });
  expect(view.blocks[0]!.containers[1]!.style.marker).toEqual({ kind: "checkbox", checked: true });
  expect(view.blocks[0]!.containers[1]!.key).toBe(item.key);
  expectInStep(session, view);
});

test("deleting backward removes an emoji whole", () => {
  const { session, view, caret } = open("a😀\n");
  caret(0, 3);
  view.send({ type: "delete", direction: "backward", unit: "character" });
  expect(view.blocks[0]!.text).toBe("a");
  expectInStep(session, view);
});

test("a change from elsewhere reaches the view while it is typing in another block", () => {
  const { session, view, caret } = open("mine\n\ntheirs\n");
  caret(0, 4);
  view.type("!");
  session.transact(session.state.tr.insertText("X", session.state.doc.content.size - 1));
  expect(view.blocks.map((block) => block.text)).toEqual(["mine!", "theirsX"]);
  expect(view.selection!.head).toEqual({ block: view.blocks[0]!.key, offset: 5 });
  view.type("?");
  expectInStep(session, view);
});

test("random editing keeps the view, the engine and the document in step", () => {
  const sources = ["lists.md", "callouts.md", "obsidian-note.md", "columns.md", "code.md"];
  const typed = ["a", " ", "-", "#", "*", "x", "1", ".", ">", "`", "é", "😀", "["];
  const commands = [
    "bold",
    "italic",
    "bulletList",
    "orderedList",
    "taskList",
    "blockquote",
    "codeBlock",
    "indent",
    "outdent",
    "undo",
    "redo",
    "heading",
    "paragraph",
  ];
  for (const [index, source] of sources.entries()) {
    const { session, view } = open(readFileSync(join(FIXTURES, source), "utf8"));
    let seed = 1234 + index;
    const random = (below: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % below;
    };
    const point = () => {
      const block = view.blocks[random(view.blocks.length)]!;
      return { block: block.key, offset: random(block.text.length + 1) };
    };
    for (let step = 0; step < 400; step++) {
      const roll = random(100);
      const head = view.selection?.head;
      const block = head ? view.block(head.block) : null;
      if (roll < 15 || !head || !block) {
        const anchor = point();
        view.send({ type: "select", anchor, head: roll < 4 ? point() : anchor });
      } else if (roll < 60) {
        const text = typed[random(typed.length)]!;
        if (
          block.kind === "text" &&
          view.selection!.anchor.offset === head.offset &&
          view.selection!.anchor.block === head.block
        )
          view.type(text);
        else
          view.send({ type: "edit", from: view.selection!.anchor, to: head, text, applied: false });
      } else if (roll < 70) {
        view.send({ type: "split" });
      } else if (roll < 82) {
        const unit = (["character", "word", "line"] as const)[random(3)]!;
        view.send({ type: "delete", direction: random(2) ? "backward" : "forward", unit });
      } else if (roll < 95) {
        view.send({
          type: "command",
          name: commands[random(commands.length)]!,
          args: { level: 1 + random(3) },
        });
      } else if (roll < 98) {
        view.send({ type: "paste", text: "pasted\nlines\n\nhere" });
      } else {
        view.send({ type: "lineBreak" });
      }
      try {
        expectInStep(session, view);
      } catch (error) {
        throw new Error(`${source} step ${step}: ${String(error)}`, { cause: error });
      }
    }
  }
});
