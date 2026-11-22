// A chat is a page with a `chat` property naming its agent. The conversation is the page's body
// (the main process appends to it), so a chat is found, linked, synced and exported as any page.
import { atTop, createAndOpen, createMissing, resolvePath } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";

export const CHAT_KEY = "chat";
// The top-level page new chats go under, made with the first one.
export const CHATS_TITLE = "Chats";
export const NEW_CHAT_TITLE = "New chat";
// The agent picked last, on this device.
export const LAST_AGENT_KEY = "agent";
export const DEFAULT_AGENT = "claude-code";

// The agent a page's chat runs with, or null when the page is not a chat.
export function chatAgentOf(properties: Record<string, unknown> | null | undefined): string | null {
  const value = properties?.[CHAT_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// A chat's title from its first message: the first line, cut at a word.
export function chatTitle(message: string, max = 60): string {
  const line = (message.trim().split("\n")[0] ?? "").replace(/\s+/g, " ").trim();
  // Characters a title cannot keep as a file name or a link target.
  const plain = line
    .replace(/[[\]|#^/\\:]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain || NEW_CHAT_TITLE;
  const cut = plain.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

// Makes a chat under "Chats" and opens it.
export async function newChat(app: AppApi, agentId: string): Promise<string> {
  const { workspaceId } = app.workspace;
  const match = await resolvePath(app, CHATS_TITLE);
  let parentId: string | null = match.missing.length ? null : match.id;
  if (parentId === null) {
    parentId = await app.backend.transaction(
      "New chat",
      (ops) => createMissing(ops, workspaceId, match),
      { history: false },
    );
  }
  const place = await atTop(app.backend, workspaceId, parentId);
  return createAndOpen(app, (id) =>
    app.backend.ops.doc.create({
      workspaceId,
      id,
      parentId,
      title: NEW_CHAT_TITLE,
      properties: { [CHAT_KEY]: agentId },
      ...place,
    }),
  );
}
