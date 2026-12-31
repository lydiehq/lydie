// The key a title is found by: last path segment, no `.md`, trimmed, lower-cased.
export function linkKey(refOrTitle: string): string {
  const last = refOrTitle.split("/").pop() ?? refOrTitle;
  return last.replace(/\.md$/i, "").trim().normalize("NFC").toLowerCase();
}

// The title key a link target points at. `X.base` (an embedded database, as in Obsidian's
// `![[Tasks.base#View]]`) points at the database document titled X; a title keeps its `.base`.
export function targetKey(target: string): string {
  return linkKey(target.replace(/\.base$/i, ""));
}
