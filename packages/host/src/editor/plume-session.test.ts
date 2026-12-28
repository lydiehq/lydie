import { expect, test } from "bun:test";

import { parse, save, schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";

import { createPlumeSession, saveReported, undrawnNode } from "./plume-session.ts";
import type { Saved } from "./plume-session.ts";

test("an edit in the native view is saved into the Markdown it was loaded from", () => {
  const session = createPlumeSession();
  const markdown = "# Title\n\n* kept as written\n* second\n\nA paragraph.\n";
  const shown = session.show("a", markdown)!;
  const doc = JSON.parse(shown.json) as { content: { content: { text: string }[] }[] };
  doc.content[2]!.content[0]!.text = "A paragraph, edited.";
  const saved = session.changed("a", JSON.stringify(doc))!;
  // The list keeps its `*` markers: only the changed block is written again.
  expect(saved.markdown).toBe("# Title\n\n* kept as written\n* second\n\nA paragraph, edited.\n");
  // The app hands the save back; the view must not be loaded again from it.
  expect(session.show("a", saved.markdown)).toBeNull();
  expect(session.show("a", "Changed elsewhere.\n")).not.toBeNull();
});

test("Lydie's own nodes are ones the native view draws", () => {
  expect(undrawnNode("- [ ] a task with a [[Link]]\n\n> [!note] A callout\n> text\n")).toBeNull();
  expect(undrawnNode("| a | b |\n| - | - |\n| 1 | 2 |\n")).toBeNull();
});

test("edits whose save failed come back, still unsaved, when the document is opened again", () => {
  const markdown = "A paragraph.\n";
  const first = createPlumeSession();
  first.show("b", markdown);
  // A node the schema does not have: `save` cannot write it.
  const unsavable = JSON.stringify({ type: "doc", content: [{ type: "nothing" }] });
  expect(() => first.changed("b", unsavable)).toThrow();

  const again = createPlumeSession();
  expect(again.show("b", markdown)!.json).toBe(unsavable);
  expect(again.kept("b")?.json).toBe(unsavable);
  // Once a save goes through, the body is the app's again.
  const fine = JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Saved at last." }] }],
  });
  expect(again.changed("b", fine)!.markdown).toBe("Saved at last.\n");
  expect(again.kept("b")).toBeNull();
});

// The engine in Bun, as the native view runs it: its `changes()` are what the view reports.
function engineFor(json: string) {
  const engine = new Session({
    ...lydiePreset(schema, { mac: true }),
    schema,
    doc: JSON.parse(json),
    mac: true,
  });
  let rev = engine.snapshot().rev;
  const type = (block: number, text: string) => {
    const key = engine.blocks[block]!.key;
    const at = { block: key, offset: engine.blocks[block]!.text.length };
    rev = engine.dispatch({ type: "edit", from: at, to: at, text, applied: false, rev }).rev;
  };
  return { engine, type, changes: () => JSON.stringify(engine.changes()) };
}

test("a save from the view's changes writes what saving its whole document writes", () => {
  const markdown = "# Title\n\n* kept as written\n* second\n\nA paragraph.\n\nThe last one.\n";
  const session = createPlumeSession();
  const view = engineFor(session.show("c", markdown)!.json);

  view.type(3, " Edited.");
  const whole = save({
    original: parse(markdown),
    doc: view.engine.state.doc.toJSON() as { type: string },
  });
  const first = session.changes("c", view.changes());
  expect(first).not.toBe("whole");
  expect((first as Saved)!.markdown).toBe(whole.source);
  expect(whole.source).toBe(
    "# Title\n\n* kept as written\n* second\n\nA paragraph. Edited.\n\nThe last one.\n",
  );

  // The next save is relative to this one, on both sides.
  view.type(1, " more");
  const second = session.changes("c", view.changes()) as Saved;
  expect(second!.markdown).toBe(
    "# Title\n\n* kept as written more\n* second\n\nA paragraph. Edited.\n\nThe last one.\n",
  );
  expect(session.changes("c", view.changes())).toBeNull();
});

test("changes that do not fit, or leave another count of blocks, fall back to the whole document", async () => {
  const markdown = "One.\n\nTwo.\n";
  const session = createPlumeSession();
  session.show("d", markdown);
  const block = { type: "paragraph", content: [{ type: "text", text: "Changed." }] };
  const outside = JSON.stringify({ replacements: [{ from: 5, to: 6, nodes: [block] }], count: 2 });
  expect(session.changes("d", outside)).toBe("whole");
  const miscounted = JSON.stringify({
    replacements: [{ from: 0, to: 1, nodes: [block] }],
    count: 3,
  });
  expect(session.changes("d", miscounted)).toBe("whole");

  const doc = {
    type: "doc",
    content: [block, { type: "paragraph", content: [{ type: "text", text: "Two." }] }],
  };
  let asked = 0;
  const result = await saveReported(session, { id: "d", changes: outside }, async () => {
    asked++;
    return { id: "d", json: JSON.stringify(doc) };
  });
  expect(asked).toBe(1);
  expect(result).toEqual({ saved: { markdown: "Changed.\n\nTwo.\n", revision: 1 }, whole: true });
});
