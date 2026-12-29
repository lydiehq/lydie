import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { schema } from "@lydie/markdown";
import type { Preset } from "@lydie/plume";
import { TextSelection } from "prosemirror-state";

import { expectInStep, find, open } from "../test/open";
import { lydiePreset } from "./index";

const FIXTURES = join(import.meta.dir, "../../markdown/fixtures/ofm");

test("unfolding a callout puts its blocks in place of the fold block, and folding takes them out", () => {
  const { session, view } = open("> [!toggle]-\n> Line\n>\n> hidden\n\nafter\n");
  const [line, fold] = view.blocks;
  expect(fold!.type).toBe("fold");
  const unfolded = view.send({ type: "event", key: fold!.key, name: "unfold" });
  expect(unfolded.patches.filter((patch) => patch.type === "splice")).toEqual([
    { type: "splice", after: line!.key, remove: [fold!.key], insert: [session.blocks[1]!] },
  ]);
  expect(view.blocks.map((block) => block.text)).toEqual(["Line", "hidden", "after"]);
  expectInStep(session, view);

  session.transact(session.state.tr.setNodeAttribute(0, "fold", "-"));
  expect(view.blocks.map((block) => block.type)).toEqual(["paragraph", "fold", "paragraph"]);
  expect(view.blocks[0]!.key).toBe(line!.key);
  expectInStep(session, view);
});

test("random editing keeps the view, the engine and the document in step", () => {
  const grid = lydiePreset(schema, { mac: true, tables: "grid" });
  const sources: [string, Preset?][] = [
    ["lists.md"],
    ["callouts.md"],
    ["obsidian-note.md"],
    ["columns.md"],
    ["code.md"],
    ["tables.md", grid],
  ];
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
  const keys = ["Tab", "Shift-Tab", "Shift-ArrowRight", "Shift-ArrowDown", "ArrowDown", "Escape"];
  for (const [index, [source, using]] of sources.entries()) {
    const { session, view } = open(readFileSync(join(FIXTURES, source), "utf8"), using);
    // What a host saving only the changes holds: the top level as JSON, kept up by `changes`.
    const mirror = (session.state.doc.toJSON() as { content: unknown[] }).content;
    let seed = 1234 + index;
    const random = (below: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % below;
    };
    const point = () => {
      const block = view.blocks[random(view.blocks.length)]!;
      return { block: block.key, offset: random(block.text.length + 1) };
    };
    const decorate = () => {
      const size = session.state.doc.content.size;
      const a = random(size + 1);
      const b = random(size + 1);
      session.setDecorations("find", find(session, "a"));
      session.setDecorations("threads", [{ id: "t", type: "comment", from: a, to: b }]);
      session.setDecorations("presence", [{ id: "p", type: "caret", from: a, to: a }]);
      let callout: number | null = null;
      session.state.doc.descendants((node, pos) => {
        if (node.type.name === "callout") callout ??= pos;
        return callout === null;
      });
      if (callout !== null) {
        const fold = session.state.doc.nodeAt(callout)!.attrs.fold === "-" ? "+" : "-";
        session.transact(session.state.tr.setNodeAttribute(callout, "fold", fold));
      }
    };
    for (let step = 0; step < 400; step++) {
      if (step % 50 === 0) decorate();
      const roll = random(100);
      const head = view.selection?.head;
      const block = head ? view.block(head.block) : null;
      if (roll < 15 || !head || !block) {
        const anchor = point();
        // In a table, a few blocks on is often another cell of it: cells get selected.
        const near = () => {
          const at = view.blocks.findIndex((shown) => shown.key === anchor.block);
          const block = view.blocks[Math.min(view.blocks.length - 1, at + 1 + random(3))]!;
          return { block: block.key, offset: random(block.text.length + 1) };
        };
        const head = roll < 4 ? point() : using && roll < 10 ? near() : anchor;
        view.send({ type: "select", anchor, head });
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
      } else if (roll < 95 && using && random(2)) {
        view.send({ type: "key", key: keys[random(keys.length)]! });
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
        if (step % 7 === 0 || roll >= 98) {
          const changes = session.changes();
          for (const { from, to, nodes } of [...(changes?.replacements ?? [])].reverse()) {
            mirror.splice(from, to - from, ...nodes);
          }
          if (changes) expect(changes.count).toBe(mirror.length);
          expect(mirror).toEqual((session.state.doc.toJSON() as { content: unknown[] }).content);
        }
        expectInStep(session, view);
      } catch (error) {
        throw new Error(`${source} step ${step}: ${String(error)}`, { cause: error });
      }
    }
  }
});

test.each([
  ["taskItem", "[] ", "[] "],
  ["quotationMark", "\u201C ", "\u201C "],
  ["horizontalRule", "---", "---"],
  // What a keyboard with smart punctuation makes of the second dash.
  ["horizontalRule", "\u2014-", "\u2014-"],
  ["wikiLink", "see [[Note]]", "see [[Note]]"],
])("Backspace right after the rule %s gives back what was typed: %s", (name, typed, text) => {
  for (const intent of [
    { type: "delete", direction: "backward", unit: "character" } as const,
    { type: "key", key: "Backspace" } as const,
  ]) {
    const { session, view } = open("\n");
    let ruled: string | null = null;
    for (const char of typed) ({ ruled } = view.type(char));
    expect(ruled).toBe(name);
    const update = view.send(intent);
    expect(update.handled).toBe(true);
    expect(update.ruled).toBeNull();
    expect(view.blocks.map((block) => block.text)).toEqual([text]);
    expect(view.selection!.head).toEqual({ block: view.blocks[0]!.key, offset: text.length });
    expectInStep(session, view);
  }
});

test("the line a page gets at its end at the first tap is nothing to undo", () => {
  const { session, view, caret } = open("one\n\n- two\n");
  caret(1, 1);
  expect(session.state.doc.childCount).toBe(3);
  expect(view.last?.format.canUndo).toBe(false);
  view.type("x");
  expect(view.last?.format.canUndo).toBe(true);
});

test("no caret stays inside an emoji in a formula", () => {
  const thumb = "👍🏽";
  for (let within = 1; within < thumb.length; within++) {
    const { session } = open(`a $x${thumb}$ b\n`);
    let start = 0;
    session.state.doc.descendants((node, pos) => {
      if (node.type.name === "mathInline") start = pos + 2;
    });
    const { doc, tr } = session.state;
    session.transact(tr.setSelection(TextSelection.create(doc, start + within)));
    expect(session.state.selection.head).toBe(start + thumb.length);
  }
});
