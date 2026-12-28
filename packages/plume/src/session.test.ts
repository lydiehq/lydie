import { expect, test } from "bun:test";

import { parse } from "../test/markdown";
import { expectInStep, find, open, preset } from "../test/open";
import { SAMPLES } from "../test/samples";
import { testSchema as schema } from "../test/schema";
import { ReferenceView } from "../test/view";
import { highlightCode, Session, standardPreset } from "./index";
import type { Preset } from "./index";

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

test("Backspace right after an input rule takes it back and leaves the typed text", () => {
  const { session, view, caret } = open("x\n\ny\n");
  caret(0, 1);
  view.send({ type: "split" });
  view.type("-");
  // The update says so, and an adapter knows the next Backspace takes the rule back.
  expect(view.type(" ").ruled).toBe("bulletList");
  expect(view.blocks[1]!.containers.map((container) => container.type)).toEqual([
    "bulletList",
    "listItem",
  ]);
  view.send({ type: "delete", direction: "backward", unit: "character" });
  expect(view.ruled).toBeNull();
  expect(view.blocks.map((block) => [block.text, block.containers.length])).toEqual([
    ["x", 0],
    ["- ", 0],
    ["y", 0],
  ]);
  expect(view.selection!.head).toEqual({ block: view.blocks[1]!.key, offset: 2 });
  expectInStep(session, view);
});

test("Backspace after typing past an input rule deletes a character as usual", () => {
  const { session, view, caret } = open("x\n");
  caret(0, 1);
  view.send({ type: "split" });
  view.type("-");
  view.type(" ");
  view.type("a");
  view.send({ type: "delete", direction: "backward", unit: "character" });
  expect(view.blocks[1]!.text).toBe("");
  expect(view.blocks[1]!.containers.map((container) => container.type)).toEqual([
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

test("text typed where the view deleted a letter takes the deleted letter's marks", () => {
  for (const [markdown, letter, runs] of [
    ["**bold**x\n", 4, [{ from: 0, to: 4, marks: [{ type: "bold" }] }]],
    ["x**bold**\n", 1, [{ from: 1, to: 5, marks: [{ type: "bold" }] }]],
  ] as const) {
    const { session, view, at, caret } = open(markdown);
    caret(0, letter + 1);
    view.type("", at(0, letter), at(0, letter + 1));
    expect(view.type("y").patches).toEqual([]);
    expect(view.blocks[0]!.runs).toEqual(runs);
    expectInStep(session, view);
  }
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
  expect(view.blocks.slice(0, 3).map((block) => block.containers[1]!.style.marker)).toEqual([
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
  const grid = standardPreset(schema, { mac: true, tables: "grid" });
  const sources: [string, Preset?][] = [
    [SAMPLES.lists],
    [SAMPLES.quotes],
    [SAMPLES.mixed],
    [SAMPLES.tables],
    [SAMPLES.tables, grid],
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
    const { session, view } = open(source, using);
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
  ["heading", "## ", "## "],
  ["bulletList", "- ", "- "],
  ["orderedList", "3. ", "3. "],
  ["taskList", "[] ", "[] "],
  ["blockquote", "> ", "> "],
  ["codeBlock", "```ts ", "```ts "],
  ["bold", "a **b**", "a **b**"],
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

test("a rule is not taken back once anything else happened", () => {
  const steps: ((opened: ReturnType<typeof open>) => void)[] = [
    ({ view }) => view.type("x"),
    ({ view }) => view.send({ type: "key", key: "Mod-b" }),
    ({ caret }) => caret(1, 0),
    ({ session }) =>
      session.transact(session.state.tr.insertText("R", session.state.doc.content.size - 1)),
  ];
  for (const step of steps) {
    const opened = open("one\n\nafter\n");
    const { session, view } = opened;
    for (const char of "# ") view.type(char);
    expect(view.ruled).toBe("heading");
    step(opened);
    expect(view.last!.ruled).toBeNull();
    view.send({ type: "delete", direction: "backward", unit: "character" });
    expect(view.blocks.map((block) => block.text).join("")).not.toContain("#");
    expectInStep(session, view);
  }
});

test("a long page opens with its first blocks, and the rest comes when asked or with any update", () => {
  const markdown = Array.from({ length: 300 }, (_, index) =>
    index % 9 === 4 ? `- item ${index}\n- two` : `Line **${index}**`,
  ).join("\n\n");
  const doc = parse(`${markdown}\n`).doc;
  const make = () => new Session({ ...preset, schema, doc, mac: true });
  const whole = make().snapshot();

  const session = make();
  const first = session.snapshot(40);
  expect(first.more).toBe(true);
  expect(first.blocks).toEqual(whole.blocks.slice(0, first.blocks.length));
  expect(first.blocks.length).toBeLessThan(45);
  expect(first.selection).toEqual(whole.selection);
  expect(first.format).toEqual(whole.format);
  const view = new ReferenceView(session, first);
  let updates = 0;
  while (view.partial) {
    view.apply(session.more(60));
    updates++;
  }
  expect(updates).toBe(5);
  expect(view.blocks).toEqual(whole.blocks);
  expect(whole.more).toBeUndefined();

  // Typed before the rest was asked for: the answer brings it.
  const early = make();
  const typing = new ReferenceView(early, early.snapshot(40));
  typing.type("x", { block: typing.blocks[3]!.key, offset: 2 });
  expect(typing.partial).toBe(false);
  expect(typing.blocks).toHaveLength(whole.blocks.length);
  expectInStep(early, typing);

  // Something from elsewhere, below what the view holds.
  const remote = make();
  const watching = new ReferenceView(remote, remote.snapshot(40));
  const end = remote.state.doc.content.size - 1;
  remote.transact(remote.state.tr.insertText("!", end));
  expect(watching.blocks.at(-1)!.text).toBe("Line 299!");
  expectInStep(remote, watching);
  expect(make().snapshot(100_000).more).toBeUndefined();
});

test("a code block's tokens colour it, are kept while it is, and follow what is typed", () => {
  let calls = 0;
  const using = highlightCode(preset, (text, language) => {
    calls++;
    const tokens = [...text.matchAll(/\b(let|const)\b/g)];
    return language === "ts"
      ? tokens.map(({ index, 0: word }) => ({
          from: index,
          to: index + word.length,
          type: "keyword",
        }))
      : [];
  });
  const { session, view, caret } = open("```ts\nlet a\nle b\n```\n\nlet it be\n", using);
  const colours = () => view.blocks[0]!.decorations?.map(({ type, from, to }) => [type, from, to]);
  expect(colours()).toEqual([["keyword", 0, 3]]);
  expect(view.blocks[1]!.decorations).toBeUndefined();
  caret(1, 1);
  view.type("x");
  const before = calls;
  caret(0, 8);
  const update = view.type("t");
  expect(calls).toBe(before + 1);
  expect(update.patches).toMatchObject([{ type: "update" }]);
  // Only colours: safe while the word is being composed.
  expect(update.patches[0]).not.toHaveProperty("text");
  expect(colours()).toEqual([
    ["keyword", 0, 3],
    ["keyword", 6, 9],
  ]);
  session.setDecorations("find", [{ id: "m", type: "match", from: 2, to: 4 }]);
  expect(colours()).toEqual([
    ["keyword", 0, 3],
    ["match", 1, 3],
    ["keyword", 6, 9],
  ]);
  expect(calls).toBe(before + 1);
  expectInStep(session, view);
});

test("the toolbar is asked again when what a range holds changed, though the range did not", () => {
  const { session, view } = open("> one\n");
  view.send({ type: "key", key: "Escape" });
  expect(view.selection?.blocks).toBe(true);
  expect(view.last?.format.can.bold).toBe(true);
  // Someone else turns the quote's line into code, which takes no marks.
  const { state } = session;
  const code = state.schema.nodes.codeBlock!.create(null, state.schema.text("one"));
  const tr = state.tr.replaceWith(1, 6, code).setMeta("addToHistory", false);
  const { format } = session.transact(tr);
  expect(format.can.bold).toBe(false);
  expect(session.can("bold")).toBe(false);
});

test("text a view says it put into selected blocks changes nothing, and the view is put right", () => {
  for (const applied of [true, false]) {
    const { session, view } = open("one\n\ntwo\n\nthree\n");
    const [one, two] = view.blocks;
    const at = { block: one!.key, offset: 1 };
    view.send({
      type: "select",
      anchor: { block: one!.key, offset: 0 },
      head: { block: two!.key, offset: 0 },
      blocks: true,
    });
    const typed = applied
      ? view.type("x", at, at)
      : view.send({ type: "edit", from: at, to: at, text: "x", applied });
    expect(typed.handled).toBe(false);
    expect(view.selection?.blocks).toBe(true);
    expect(view.blocks.map(({ text }) => text)).toEqual(["one", "two", "three"]);
    expectInStep(session, view);
  }
});

test("a command or an event named as what every object has is none", () => {
  const { session, view } = open("> one\n");
  const [block] = view.blocks;
  for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
    expect(session.can(name)).toBe(false);
    expect(view.send({ type: "command", name }).handled).toBe(false);
    for (const key of [block!.key, block!.containers[0]!.key])
      expect(view.send({ type: "event", key, name }).handled).toBe(false);
  }
});
