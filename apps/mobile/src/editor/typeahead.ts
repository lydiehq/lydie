// What the native editor offers while `[[query` or `/query` is being typed, free of React Native.
// The `/` list is the web editor's (`defaultSlashItems` in @lydie/editor, which is DOM code and
// not for this app), as engine commands; columns stack on a phone and are left out, as the
// WebView's list leaves them out. A table has no engine command to insert it yet.

export type Typeahead = { trigger: "[[" | "/"; query: string };

export type SlashItem = {
  id: string;
  title: string;
  keywords: string[];
  // The engine command that makes the block, and its arguments.
  command: string;
  args: Record<string, unknown> | null;
};

const turnInto = (id: string, title: string, keywords: string[]): SlashItem => ({
  id,
  title,
  keywords,
  command: "turnInto",
  args: { type: id },
});

export const SLASH_ITEMS: SlashItem[] = [
  turnInto("paragraph", "Text", ["paragraph", "plain"]),
  turnInto("heading1", "Heading 1", ["h1", "title"]),
  turnInto("heading2", "Heading 2", ["h2", "subtitle"]),
  turnInto("heading3", "Heading 3", ["h3"]),
  turnInto("bulletList", "Bullet List", ["ul", "unordered"]),
  turnInto("orderedList", "Ordered List", ["ol", "numbered"]),
  turnInto("taskList", "Task List", ["todo", "checkbox"]),
  turnInto("toggle", "Toggle List", [
    "toggle",
    "collapse",
    "fold",
    "details",
    "dropdown",
    "expand",
  ]),
  turnInto("blockquote", "Blockquote", ["quote"]),
  turnInto("callout", "Callout", ["admonition", "note", "tip", "warning"]),
  turnInto("codeBlock", "Code Block", ["code", "pre", "snippet"]),
  {
    id: "mathBlock",
    title: "Math Block",
    keywords: ["latex", "equation", "formula"],
    command: "mathBlock",
    args: null,
  },
  {
    id: "horizontalRule",
    title: "Divider",
    keywords: ["hr", "rule", "separator"],
    command: "horizontalRule",
    args: null,
  },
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
