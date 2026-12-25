// Whether a page has something to lose, so an app asks before it goes to the trash. An empty page
// goes without a question: the trash and undo bring it back anyway. A database counts even without
// rows: its schema and views do.
export function hasContent(page: {
  markdown: string | null | undefined;
  children: number;
  database: boolean;
}): boolean {
  return Boolean(page.markdown?.trim()) || page.children > 0 || page.database;
}

// What the app asks then. `title` is the page's when `total`, all the documents that go, is one.
export function trashQuestion(title: string, total = 1): { message: string; confirmLabel: string } {
  return {
    message:
      total === 1
        ? `Move “${title.trim() || "Untitled"}” to the trash?`
        : `Move ${total} documents to the trash?`,
    confirmLabel: "Move to trash",
  };
}
