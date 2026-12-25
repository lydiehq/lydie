// What the native editor offers while `[[query` or `/query` is being typed, free of React Native.
// The `/` list is the web editor's (`defaultSlashItems` in @lydie/editor, which is DOM code and
// not for this app), as engine commands; columns stack on a phone and are left out, as the
// WebView's list leaves them out.

export type Typeahead = { trigger: "[[" | "/"; query: string };

export type SlashItem = {
  id: string;
  title: string;
  keywords: string[];
  // The engine command that makes the block, and its arguments.
  command: string;
  args: Record<string, unknown> | null;
};

const item = (
  id: string,
  title: string,
  keywords: string[],
  command: string,
  args: Record<string, unknown> | null = null,
): SlashItem => ({ id, title, keywords, command, args });

// The web menu's own commands for each entry.
export const SLASH_ITEMS: SlashItem[] = [
  item("paragraph", "Text", ["paragraph", "plain"], "setParagraph"),
  item("heading1", "Heading 1", ["h1", "title"], "setHeading", { level: 1 }),
  item("heading2", "Heading 2", ["h2", "subtitle"], "setHeading", { level: 2 }),
  item("heading3", "Heading 3", ["h3"], "setHeading", { level: 3 }),
  item("bulletList", "Bullet List", ["ul", "unordered"], "bulletList"),
  item("orderedList", "Ordered List", ["ol", "numbered"], "orderedList"),
  item("taskList", "Task List", ["todo", "checkbox"], "taskList"),
  item(
    "toggle",
    "Toggle List",
    ["toggle", "collapse", "fold", "details", "dropdown", "expand"],
    "turnInto",
    {
      type: "toggle",
    },
  ),
  ...[1, 2, 3].map((level) =>
    item(
      `toggleHeading${String(level)}`,
      `Toggle Heading ${String(level)}`,
      ["toggle", "collapse", "fold", `h${String(level)}`, "heading"],
      "turnInto",
      { type: `toggleHeading${String(level)}` },
    ),
  ),
  item("blockquote", "Blockquote", ["quote"], "blockquote"),
  item("callout", "Callout", ["admonition", "note", "tip", "warning"], "setCallout", {
    kind: "note",
  }),
  item("codeBlock", "Code Block", ["code", "pre", "snippet"], "setCodeBlock"),
  item("mathBlock", "Math Block", ["latex", "equation", "formula"], "mathBlock"),
  item("table", "Table", ["grid"], "insertTable", { rows: 3, columns: 3, header: true }),
  item("horizontalRule", "Divider", ["hr", "rule", "separator"], "horizontalRule"),
];

// As the web editor filters its list: what starts with the query first, then what contains it.
export function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  const starts: SlashItem[] = [];
  const contains: SlashItem[] = [];
  for (const item of SLASH_ITEMS) {
    const words = [item.title, item.id, ...item.keywords].map((word) => word.toLowerCase());
    if (words.some((word) => word.startsWith(q))) starts.push(item);
    else if (words.some((word) => word.includes(q))) contains.push(item);
  }
  return [...starts, ...contains];
}

// A page picked after `[[`: a wiki link to its title, as the web editor writes one.
export function wikiLinkTo(title: string): { command: string; args: { target: string } } {
  return { command: "insertWikiLink", args: { target: title } };
}
