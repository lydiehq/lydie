import { expect, test } from "bun:test";

import { defaultSlashItems, TURN_INTO_OPTIONS } from "@lydie/editor";
import { parse, save, schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";

import { BLOCK_ACTIONS, insertSections, TURN_INTO } from "./insert-menu.ts";

test("the insert panel has the web's blocks in the web's groups, and Turn into its kinds", () => {
  const web = defaultSlashItems.filter((item) => item.group !== "Layout");
  expect(
    insertSections().flatMap(({ title, items }) =>
      items.map((item) => [title, item.id, item.title]),
    ),
  ).toEqual(web.map((item) => [item.group!, item.id, item.title]));
  expect(TURN_INTO).toEqual([...TURN_INTO_OPTIONS]);
});

function edited(markdown: string, block: number, command: string, args: unknown) {
  const original = parse(markdown);
  const session = new Session({ ...lydiePreset(schema), schema, doc: original.doc });
  const { blocks, rev } = session.snapshot();
  const at = { block: blocks[block]!.key, offset: 0 };
  session.dispatch({ type: "select", anchor: at, head: at, rev });
  const { handled } = session.dispatch({ type: "command", name: command, args });
  return handled ? save({ original, doc: session.state.doc }).source : null;
}

test("every tile is a command the engine carries out", () => {
  for (const { id, command, args } of insertSections().flatMap(({ items }) => items)) {
    // Text is what a line already is.
    const from = id === "paragraph" ? "# Line\n" : "Line\n";
    expect([id, edited(from, 0, command, args)]).not.toEqual([id, null]);
  }
  for (const { id } of TURN_INTO) {
    const from = id === "paragraph" ? "# Line\n" : "Line\n";
    expect([id, edited(from, 0, "turnInto", { type: id })]).not.toEqual([id, null]);
  }
});

test("block actions act on the whole list item the caret is in", () => {
  const results = BLOCK_ACTIONS.filter(({ id }) => id !== "delete").map(({ command, args }) =>
    edited("- one\n- two\n- three\n", 1, command, args),
  );
  expect(results).toEqual([
    "- one\n- two\n- two\n- three\n",
    "- two\n- one\n- three\n",
    "- one\n- three\n- two\n",
  ]);
});

// `PlumeEditor.deleteBlock` sends these two.
function deleted(markdown: string, block: number) {
  const original = parse(markdown);
  const session = new Session({
    ...lydiePreset(schema, { tables: "grid" }),
    schema,
    doc: original.doc,
  });
  const text = () => save({ original, doc: session.state.doc }).source;
  const { blocks, rev } = session.snapshot();
  const at = { block: blocks[block]!.key, offset: 0 };
  session.dispatch({ type: "select", anchor: at, head: at, rev });
  session.dispatch({ type: "select", anchor: at, head: at, blocks: true });
  session.dispatch({ type: "delete", direction: "backward", unit: "character" });
  const result = text();
  session.dispatch({ type: "command", name: "undo" });
  expect(text()).toBe(markdown);
  return result;
}

test("Delete takes the block the caret is in, an item with what is under it, and one undo brings it back", () => {
  expect(deleted("One\n\nTwo\n\nThree\n", 1)).toBe("One\n\nThree\n");
  expect(deleted("- a\n  - x\n- c\n", 0)).toBe("- c\n");
  expect(deleted("A\n\n- a\n", 1)).toBe("A\n");
  expect(deleted("A\n\n![[x.png]]\n\nB\n", 1)).toBe("A\n\nB\n");
  expect(deleted("A\n\n| a | b |\n| - | - |\n| c | d |\n\nZ\n", 3)).toBe("A\n\nZ\n");
});
