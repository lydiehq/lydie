// A chat is a thing of its own, not a page: it has a tab (`/chats/<id>`) and a row in the
// sidebar, and the shell keeps what was said in it.
import type { AppApi } from "@lydie/plugin-api";
import type { AgentsApi } from "@lydie/plugin-api/hosted";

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
