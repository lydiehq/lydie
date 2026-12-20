import { expect, test } from "bun:test";

import { createPlumeSession, plumeDraws } from "./plume-session";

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
  expect(plumeDraws("- [ ] a task with a [[Link]]\n\n> [!note] A callout\n> text\n")).toBe(true);
  expect(plumeDraws("| a | b |\n| - | - |\n| 1 | 2 |\n")).toBe(true);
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
