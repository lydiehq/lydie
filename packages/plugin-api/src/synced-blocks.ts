// Synced blocks: content kept in a page of its own and shown, editable, wherever that page is
// embedded whole (`![[Page]]`). `doc.createSyncedBlock` makes the page; these put its embed where
// the blocks were, in the editor that has them open.
import { embeddableRange, parseWikiLink } from "@lydie/editor";
import type { Editor, JSONContent } from "@lydie/editor";

import type { AppApi } from "./plugin.ts";

// Embedded editors to focus when they appear, by document (a synced block just made).
const focusWanted = new Map<string, "start" | "end">();

// Called by an embedded editor once it is ready: where to put the caret, if it should take it.
export function takeEmbedFocus(docId: string): "start" | "end" | null {
  const where = focusWanted.get(docId) ?? null;
  focusWanted.delete(docId);
  return where;
}

// The page an editor shows: the nearest `data-doc-id` around it (an embedded editor's own page,
// else the doc view's).
export function docIdOfEditor(editor: Editor): string | null {
  if (editor.isDestroyed) return null;
  return editor.view.dom.closest("[data-doc-id]")?.getAttribute("data-doc-id") ?? null;
}

// Follows a position through the editor's changes until `stop`.
function track(editor: Editor, range: { from: number; to: number }) {
  let { from, to } = range;
  const onTransaction = ({
    transaction,
  }: {
    transaction: { mapping: { map(pos: number, assoc?: number): number } };
  }) => {
    from = transaction.mapping.map(from, 1);
    to = transaction.mapping.map(to, -1);
  };
  editor.on("transaction", onTransaction);
  return {
    get: () => ({ from, to: Math.max(from, to) }),
    stop: () => void editor.off("transaction", onTransaction),
  };
}

function embedNode(embed: string): JSONContent {
  return { type: "embed", attrs: parseWikiLink(embed.replace(/^!\[\[/, "").replace(/\]\]$/, "")) };
}

async function create(app: AppApi, docId: string, markdown: string) {
  return app.backend.execute(
    "doc.createSyncedBlock",
    { id: docId, markdown },
    { scope: app.historyScope() },
  );
}

// Turns the selected blocks of page `docId` (the caret's block when nothing is selected) into a
// synced block: their content goes to a new page under it, and its embed takes their place.
// Resolves false when there is nothing that can be turned.
export async function turnIntoSyncedBlock(
  app: AppApi,
  editor: Editor,
  docId: string,
): Promise<boolean> {
  const range = embeddableRange(editor.state);
  if (!range || range.from === range.to) return false;
  const slice = editor.state.doc.slice(range.from, range.to);
  const markdown = app.editor.toMarkdown("", { type: "doc", content: slice.content.toJSON() });
  const tracked = track(editor, range);
  try {
    const { document, embed } = await create(app, docId, markdown);
    if (editor.isDestroyed) return true;
    focusWanted.set(document.id, "start");
    editor.chain().insertContentAt(tracked.get(), embedNode(embed)).run();
    return true;
  } finally {
    tracked.stop();
  }
}

// A new, empty synced block at the caret (the `/` menu): in place of an empty line, else after
// the caret's block. Its editor takes the caret once it is drawn.
export async function insertSyncedBlock(app: AppApi, editor: Editor, docId: string): Promise<void> {
  const { $from } = editor.state.selection;
  const empty = $from.parent.isTextblock && $from.parent.content.size === 0 && $from.depth > 0;
  const at = empty
    ? { from: $from.before(), to: $from.after() }
    : { from: $from.after(1), to: $from.after(1) };
  const tracked = track(editor, at);
  try {
    const { document, embed } = await create(app, docId, "");
    if (editor.isDestroyed) return;
    focusWanted.set(document.id, "start");
    editor.chain().insertContentAt(tracked.get(), embedNode(embed)).run();
  } finally {
    tracked.stop();
  }
}

// The blocks a synced block holds, to put in place of its embed ("Unsync"): the embedded editor's
// content when it is open, else its page's Markdown.
export function syncedContent(
  app: AppApi,
  source: { editor?: Editor | null; markdown?: string | null },
): JSONContent[] {
  const live = source.editor && !source.editor.isDestroyed ? source.editor.getJSON() : null;
  const content = live ?? app.editor.fromMarkdown(source.markdown ?? "").content;
  return content.content?.length ? content.content : [{ type: "paragraph" }];
}

// Text for the clipboard that pastes as the same synced block: the embed, in the editor's HTML
// and as Markdown.
export function syncedBlockClipboard(target: string): { html: string; text: string } {
  const escaped = target.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return {
    html: `<div data-type="embed" data-target="${escaped}"></div>`,
    text: `![[${target}]]`,
  };
}
