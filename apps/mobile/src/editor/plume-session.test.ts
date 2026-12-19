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

test("a page with a node the native view does not draw is left to the WebView", () => {
  expect(plumeDraws("- [ ] a task with a [[Link]]\n\n> quote\n")).toBe(true);
  expect(plumeDraws("| a | b |\n| - | - |\n| 1 | 2 |\n")).toBe(false);
  expect(plumeDraws("> [!note] A callout\n> text\n")).toBe(false);
});
