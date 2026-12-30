// Where a capture goes: the inbox (the contract's `inbox.capture`, the same operation the web
// clipper and automations use through the API), a new page, or the end of an existing page. Each
// is one undoable step.
import { formatDate } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";

// Per-device name of the inbox page (default "Inbox").
export const INBOX_KEY = "inbox";

export type Mode = "inbox" | "page" | "append";
export const MODES: readonly Mode[] = ["inbox", "page", "append"];

export type Target =
  | { mode: "inbox" }
  // `parentId` null: a top-level page.
  | { mode: "page"; parentId: string | null }
  | { mode: "append"; docId: string };

// A capture as a page: the first line with text is the title (without Markdown heading marks),
// what follows it the body.
export function splitPage(text: string): { title: string; markdown: string | null } {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) return { title: "", markdown: null };
  const title = lines[first]!.trim().replace(/^#{1,6}\s+/, "");
  const body = lines
    .slice(first + 1)
    .join("\n")
    .trim();
  return { title, markdown: body || null };
}

// Sends the capture; resolves to the document that holds it, or null when there was nothing to
// send.
export async function send(
  app: AppApi,
  target: Target,
  text: string,
  now = new Date(),
): Promise<string | null> {
  if (!text.trim()) return null;
  const options = { scope: app.historyScope(), label: "Quick capture" };
  const workspaceId = app.workspace.workspaceId;
  if (target.mode === "page") {
    const { title, markdown } = splitPage(text);
    const doc = await app.backend.ops.doc.create(
      {
        workspaceId,
        parentId: target.parentId,
        title: title.slice(0, 255),
        ...(markdown === null ? {} : { markdown }),
      },
      options,
    );
    return doc.id;
  }
  if (target.mode === "append") {
    await app.backend.ops.doc.updateBody(
      { id: target.docId, edits: [{ type: "append", newStr: text.trim() }] },
      options,
    );
    return target.docId;
  }
  const inbox = app.storage.get<string>(INBOX_KEY)?.trim() || "Inbox";
  const result = await app.backend.ops.inbox.capture(
    { workspaceId, markdown: text, time: formatDate(now, "HH:mm"), inbox },
    options,
  );
  return result.inboxId;
}

export type InboxLine = { time: string | null; text: string };

// The newest of the inbox's own lines (its top-level list items), newest first, as plain text.
export function latestLines(markdown: string, count: number): InboxLine[] {
  const lines: InboxLine[] = [];
  for (const line of markdown.split("\n")) {
    const item = /^[-*] (?:\[[ xX]\] )?(?:(\d\d:\d\d) )?(.*)$/.exec(line);
    if (!item) continue;
    const text = item[2]!
      .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|[*_`~])/g, "")
      .trim();
    if (text) lines.push({ time: item[1] ?? null, text });
  }
  return lines.slice(-count).reverse();
}

// What was copied, as the editor's blocks: a paragraph a line.
export function copiedBlocks(text: string): { type: "paragraph"; content?: object[] }[] {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) =>
      line.trim()
        ? { type: "paragraph" as const, content: [{ type: "text", text: line }] }
        : { type: "paragraph" as const },
    );
}

// What was typed when the box closed without sending, kept for a while so that closing it by
// accident (or to look something up) loses nothing. In memory: gone with the window.
const DRAFT_LIFETIME = 5 * 60_000;
let draft: { content: unknown; at: number } | null = null;

// `content`: the editor's document, or null when there is nothing in it.
export function keepDraft(content: unknown, now = Date.now()) {
  draft = content === null ? null : { content, at: now };
}

export function draftContent<T>(now = Date.now()): T | null {
  return draft && now - draft.at <= DRAFT_LIFETIME ? (draft.content as T) : null;
}
