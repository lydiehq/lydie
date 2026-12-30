import { expect, test } from "bun:test";

import { parse, save, schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";

import { lydiePreset } from "./index";

const TWO = "![[1.jpg]]\n\n![[2.jpg]]\n";

// Two files at the caret, a letter typed after them, then everything taken back.
function put(markdown: string, block: number, offset: number, head = offset) {
  const original = parse(markdown);
  const preset = lydiePreset(schema, { tables: "grid" });
  const session = new Session({ ...preset, schema, doc: original.doc });
  const text = () => save({ original, doc: session.state.doc }).source;
  const { key } = session.snapshot().blocks[block]!;
  session.dispatch({
    type: "select",
    anchor: { block: key, offset },
    head: { block: key, offset: head },
  });
  const { selection } = session.dispatch({
    type: "command",
    name: "insertEmbeds",
    args: { targets: ["1.jpg", "2.jpg"] },
  });
  const inserted = text();
  const { anchor, head: to } = selection!;
  session.dispatch({ type: "edit", from: anchor, to, text: "x", applied: false });
  expect(text()).toContain("1.jpg");
  expect(text()).toContain("2.jpg");
  session.dispatch({ type: "command", name: "undo" });
  session.dispatch({ type: "command", name: "undo" });
  expect(text()).toBe(markdown);
  return inserted;
}

test("files put in together all stay, and no text goes for them", () => {
  expect(put("", 0, 0)).toBe(TWO);
  expect(put("Hello\n\nNext\n", 0, 3)).toBe(`Hello\n\n${TWO}\nNext\n`);
  expect(put("Hello\n\nNext\n", 0, 1, 4)).toBe(`Hello\n\n${TWO}\nNext\n`);
  expect(put("![[old.png]]\n", 0, 0, 1)).toBe(`![[old.png]]\n\n${TWO}`);
  expect(put("- a\n- b\n", 0, 1)).toBe("- a\n\n  ![[1.jpg]]\n\n  ![[2.jpg]]\n- b\n");
  const table = "| a | b |\n| - | - |\n| c | d |\n";
  expect(put(table, 0, 1)).toBe(`${table}\n${TWO}`);
});

test("the caret goes to a line of its own before what is no line, and what is there stays", () => {
  expect(put("Hello\n\n---\n", 0, 3)).toContain(`Hello\n\n${TWO}`);
  expect(put("Hello\n\n> [!note]- Closed\n> hidden\n", 0, 3)).toContain("> hidden");
  expect(put("Hello\n\n- item\n", 0, 3)).toContain("- item");
});
