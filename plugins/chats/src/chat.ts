// A chat is a thing of its own, not a page: it has a tab (`/chats/<id>`) and a row in the
// sidebar, and the shell keeps what was said in it.
import { atTop, createAndOpen } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import type { AgentsApi, ChatMessage } from "@lydie/plugin-api/hosted";

export const NEW_CHAT_TITLE = "New chat";
// The agent picked last, on this device.
export const LAST_AGENT_KEY = "agent";
export const DEFAULT_AGENT = "claude-code";

const PREFIX = "/chats/";
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const chatPath = (chatId: string) => `${PREFIX}${chatId}`;

// The chat a tab shows, or null (also for the tab of a page being written, `/chats/writing/…`).
export function chatIdOf(path: string | null | undefined): string | null {
  if (!path?.startsWith(PREFIX)) return null;
  const id = path.slice(PREFIX.length);
  return ID.test(id) ? id : null;
}

// Makes a chat with the agent picked last (if this device still offers it) and opens it.
export async function newChat(app: AppApi, agents: AgentsApi): Promise<string> {
  const list = await agents.list().catch(() => []);
  const last = app.storage.get<string>(LAST_AGENT_KEY);
  const agentId = list.find((a) => a.id === last)?.id ?? list[0]?.id ?? DEFAULT_AGENT;
  const chat = await agents.create(agentId);
  app.open(chatPath(chat.id));
  return chat.id;
}

// A chat as a page's Markdown: the person's messages are block quotes, the agent's replies the
// text between them, so it reads as a conversation in any Markdown editor.
export function chatMarkdown(messages: readonly ChatMessage[]): string {
  return messages
    .map((message) => {
      const text = message.text.trim();
      if (message.role !== "user") return text;
      return text
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n");
    })
    .filter(Boolean)
    .join("\n\n");
}

// Characters a page's title cannot keep as a file name or a link target.
const pageTitle = (title: string) =>
  title
    .replace(/[[\]|#^/\\:]/g, " ")
    .replace(/\s+/g, " ")
    .trim() || NEW_CHAT_TITLE;

// Makes a page of what was said in a chat, at the top of the workspace, and opens it in a new
// tab. The chat stays as it is: the page is a copy that is the person's to edit.
export async function saveAsPage(app: AppApi, agents: AgentsApi, chatId: string): Promise<string> {
  const [messages, place] = await Promise.all([
    agents.read(chatId),
    atTop(app.backend, app.workspace.workspaceId, null),
  ]);
  if (messages.length === 0) throw new Error("Nothing has been said in this chat yet");
  const title = agents.chats.get().find((chat) => chat.id === chatId)?.title ?? NEW_CHAT_TITLE;
  return createAndOpen(
    app,
    (id) =>
      app.backend.ops.doc.create({
        workspaceId: app.workspace.workspaceId,
        id,
        title: pageTitle(title),
        markdown: chatMarkdown(messages),
        ...place,
      }),
    { mode: "tab" },
  );
}
