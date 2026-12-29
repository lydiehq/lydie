// What the native editor offers while `[[query` is being typed, and the blocks of its insert panel: the web's `/`
// list (`defaultSlashItems` in @lydie/editor, which is DOM code and not for this app), as engine commands. A phone has
// no `/` menu. Columns stack there and are left out.

export type Typeahead = { trigger: "[["; query: string };

export type InsertItem = {
  id: string;
  title: string;
  // The engine command that makes the block, and its arguments.
  command: string;
  args: Record<string, unknown> | null;
};

const item = (
  id: string,
  title: string,
  command: string,
  args: Record<string, unknown> | null = null,
): InsertItem => ({ id, title, command, args });

// The web menu's own commands for each entry.
export const INSERT_ITEMS: InsertItem[] = [
  item("paragraph", "Text", "setParagraph"),
  item("heading1", "Heading 1", "setHeading", { level: 1 }),
  item("heading2", "Heading 2", "setHeading", { level: 2 }),
  item("heading3", "Heading 3", "setHeading", { level: 3 }),
  item("bulletList", "Bullet List", "bulletList"),
  item("orderedList", "Ordered List", "orderedList"),
  item("taskList", "Task List", "taskList"),
  item("toggle", "Toggle List", "turnInto", {
    type: "toggle",
  }),
  ...[1, 2, 3].map((level) =>
    item(`toggleHeading${String(level)}`, `Toggle Heading ${String(level)}`, "turnInto", {
      type: `toggleHeading${String(level)}`,
    }),
  ),
  item("blockquote", "Blockquote", "blockquote"),
  item("callout", "Callout", "setCallout", {
    kind: "note",
  }),
  item("codeBlock", "Code Block", "setCodeBlock"),
  item("mathBlock", "Math Block", "mathBlock"),
  item("table", "Table", "insertTable", { rows: 3, columns: 3, header: true }),
  item("horizontalRule", "Divider", "horizontalRule"),
];

// A page picked after `[[`: a wiki link to its title, as the web editor writes one.
export function wikiLinkTo(title: string): { command: string; args: { target: string } } {
  return { command: "insertWikiLink", args: { target: title } };
}
