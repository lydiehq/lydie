import { expect, test } from "bun:test";

import { parse, schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { ReferenceView } from "@lydie/plume/testing";

import { expectInStep } from "../test/open";
import { lydiePreset } from "./index";

const preset = lydiePreset(schema, { mac: true, tables: "grid" });
const MARKDOWN =
  "# Title\n\nSome **bold** text\n\n- [ ] task\n- [x] done\n\n> [!note]- Folded\n> inside\n\n```\ncode\n```\n\n| A | B |\n| --- | --- |\n| c | d |\n";

function open() {
  const session = new Session({
    ...preset,
    schema,
    doc: parse(MARKDOWN).doc,
    mac: true,
    editable: false,
  });
  return { session, view: new ReferenceView(session) };
}

test("a read-only session refuses whatever would change the document, and the view stays in step", () => {
  const { session, view } = open();
  const before = session.state.doc;
  let seed = 5;
  const random = (below: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % below;
  };
  const point = () => {
    const block = view.blocks[random(view.blocks.length)]!;
    return { block: block.key, offset: random(block.text.length + 1) };
  };
  const keys = ["Tab", "Shift-Tab", "Mod-b", "Mod-z", "Mod-d", "Mod-Alt-1", "ArrowDown", "Escape"];
  const names = Object.keys(preset.commands ?? {});
  for (let step = 0; step < 1500; step++) {
    const roll = random(9);
    const { anchor, head } = view.selection!;
    if (roll < 2) {
      const from = point();
      view.send({ type: "select", anchor: from, head: random(3) ? from : point() });
    } else if (roll === 2 && anchor.block === head.block && !view.selection!.blocks) {
      // The view shows its own typing first: the answer must put the text back.
      if (view.block(head.block).kind === "text") view.type("# ");
    } else if (roll === 3) view.send({ type: "split" });
    else if (roll === 4) view.send({ type: "delete", direction: "backward", unit: "word" });
    else if (roll === 5) view.send({ type: "paste", text: "a\nb" });
    else if (roll === 6) view.send({ type: "key", key: keys[random(keys.length)]! });
    else if (roll === 7) view.send({ type: "command", name: names[random(names.length)]! });
    else {
      const { containers } = view.blocks[random(view.blocks.length)]!;
      const key = containers[random(containers.length || 1)]?.key;
      if (key) view.send({ type: "event", key, name: "toggle" });
    }
    if (session.state.doc !== before) throw new Error(`step ${step} changed the document`);
    // A fold a reader opened is the view's alone, so a model made fresh would not have it.
    expect(view.blocks).toEqual([...session.blocks]);
  }
});

test("a read-only session selects, copies, takes changes from elsewhere, and asks for no page", () => {
  const { session, view } = open();
  const text = view.blocks[1]!.key;
  const range = { anchor: { block: text, offset: 0 }, head: { block: text, offset: 4 } };
  expect(view.send({ type: "select", ...range }).handled).toBe(true);
  expect(session.copy()!.text).toBe("Some");
  const typed = view.type("x", range.anchor, range.head);
  expect(typed.handled).toBe(false);
  expect(view.block(text).text).toBe("Some bold text");
  expect(Object.values(typed.format.can).some(Boolean)).toBe(false);
  // Mod-Alt-9 would have the host make a page no link could be put in for.
  expect(view.send({ type: "key", key: "Mod-Alt-9" }).requests).toEqual([]);

  const { doc } = session.state;
  session.transact(session.state.tr.insertText("New ", 1));
  expect(view.blocks[0]!.text).toBe("New Title");
  // Only that change: the trailing paragraph an editable session appends would be written back.
  expect(session.state.doc.childCount).toBe(doc.childCount);
  expectInStep(session, view);
});
