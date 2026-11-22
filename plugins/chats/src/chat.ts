// A chat is a thing of its own, not a page: it has a tab (`/chats/<id>`) and a row in the
// sidebar, and the shell keeps what was said in it.
import { atTop, createAndOpen, HOME_PATH } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import type { AgentInfo, AgentsApi, ChatMessage } from "@lydie/plugin-api/hosted";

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

// "New chat": the home page, whose box starts one with the first message. No chat exists until
// something is said.
export function newChat(app: AppApi): void {
  if (app.activeTab()?.path === HOME_PATH) {
    document.querySelector<HTMLElement>("[data-chat-start] textarea")?.focus();
  } else {
    app.open(HOME_PATH, { mode: "tab" });
  }
}

// The agent a new chat starts with: the one picked last, if this device still offers it.
export function startingAgent(app: AppApi, list: readonly AgentInfo[]): string {
  const last = app.storage.get<string>(LAST_AGENT_KEY);
  return list.find((a) => a.id === last)?.id ?? list[0]?.id ?? DEFAULT_AGENT;
}

// ---- The box that moves: the home page's becomes the chat's

const BOX_TRANSITION = "lydie-chat-box";
// The chat whose tab is taking the box over.
let arriving: string | null = null;

type Transitions = {
  startViewTransition?: (update: () => Promise<void>) => { finished: Promise<void> };
};

// Shows the chat in place of the page the box is on, with the box gliding from where it is to
// where the chat's box sits (a view transition; without one, or with reduced motion, at once).
export function moveBoxInto(chatId: string, box: HTMLElement | null, show: () => void): void {
  const doc = document as Document & Transitions;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || !box || still) {
    show();
    return;
  }
  box.style.viewTransitionName = BOX_TRANSITION;
  arriving = chatId;
  const transition = doc.startViewTransition(async () => {
    show();
    // The chat's tab is on screen (and has taken the name) once React has committed.
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
  void transition.finished
    .catch(() => {})
    .then(() => {
      arriving = null;
      for (const el of document.querySelectorAll<HTMLElement>("[data-chat-box]")) {
        el.style.viewTransitionName = "";
      }
    });
}

// For a chat's box as it mounts: it is the one the moving box becomes.
export function takeBox(chatId: string, box: HTMLElement | null): void {
  if (box && arriving === chatId) box.style.viewTransitionName = BOX_TRANSITION;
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
