// Following an agent as it works: the page it is about to write gets a tab beside the chat while
// the agent is still composing it, and the text is revealed there when it lands. Module state,
// shared by the chat (which sees the agent's calls), the placeholder view and the editors.
import type { ChatState } from "@lydie/plugin-api/hosted";

// A page an agent is writing that does not exist yet.
export type Writing = {
  title: string;
  // The page, once it exists: the placeholder's tab goes to it.
  docId: string | null;
  // The call failed or the turn ended without the page.
  failed: boolean;
};

const writings = new Map<string, Writing>();
// Pages whose text should be revealed in editors that show them, by when that was asked.
const reveals = new Map<string, number>();
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of [...listeners]) listener();
};

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const writingKey = (chatId: string, toolId: string) => `${chatId}/${toolId}`;
export const writingPath = (key: string) => `/chats/writing/${key}`;
export const writingKeyOf = (path: string) =>
  path.startsWith("/chats/writing/") ? path.slice("/chats/writing/".length) : null;

export const writingOf = (key: string): Writing | null => writings.get(key) ?? null;

function setWriting(key: string, writing: Writing) {
  writings.set(key, writing);
  emit();
}

// An editor that starts showing the page within this long of its arrival reveals it.
export const REVEAL_WINDOW_MS = 8000;

export function requestReveal(docId: string, now = Date.now()) {
  reveals.set(docId, now);
  emit();
}

export function revealRequested(docId: string, now = Date.now()): boolean {
  const at = reveals.get(docId);
  if (at === undefined) return false;
  if (now - at <= REVEAL_WINDOW_MS) return true;
  reveals.delete(docId);
  return false;
}

// At most this many pages the agent edits (not writes) are opened beside the chat in one turn.
const MAX_EDITED_OPENED = 3;

export type FollowActions = {
  // Opens a path beside the chat without taking the focus from it.
  openBeside(path: string): void;
  docPath(id: string): string;
};

// What one chat has already acted on, so a state that arrives again changes nothing.
export type Followed = {
  turn: number | null;
  tools: Set<string>;
  pages: Set<string>;
  // Placeholders waiting for their page, oldest first.
  pending: string[];
  editedOpened: number;
};

export const newFollowed = (): Followed => ({
  turn: null,
  tools: new Set(),
  pages: new Set(),
  pending: [],
  editedOpened: 0,
});

// Kept here, not in the chat's component: opening a pane beside the chat remounts it, and what
// it had acted on must outlive that.
const chats = new Map<string, Followed>();

// Follows a chat's agent, given the chat's newest state. `enabled` false: nothing is opened, and
// what happens meanwhile is not opened later either.
export function followChat(state: ChatState, enabled: boolean, actions: FollowActions): void {
  let followed = chats.get(state.docId);
  if (!followed) {
    // What had happened before this page was first opened is not replayed.
    followed = newFollowed();
    chats.set(state.docId, followed);
    adopt(state, followed);
  } else if (enabled) {
    follow(state, followed, actions);
  } else {
    adopt(state, followed);
  }
}

// A chat's page that opens on a turn already under way (or over) takes it as seen: only what
// happens from then on is acted on.
export function adopt(state: ChatState, followed: Followed): void {
  followed.turn = state.turn?.startedAt ?? null;
  followed.tools = new Set(state.tools.map((tool) => tool.id));
  followed.pages = new Set(state.pages.map((page) => page.id));
  followed.pending = [];
  followed.editedOpened = 0;
}

// Acts on what is new in `state` since the last call for this chat.
export function follow(state: ChatState, followed: Followed, actions: FollowActions): void {
  const turn = state.turn?.startedAt ?? null;
  if (turn !== followed.turn) {
    followed.turn = turn;
    followed.tools.clear();
    followed.pages.clear();
    followed.pending = [];
    followed.editedOpened = 0;
  }

  for (const tool of state.tools) {
    const key = writingKey(state.docId, tool.id);
    if (tool.name === "create_doc" && tool.subject && !followed.tools.has(tool.id)) {
      // The agent has named the page it is writing: it gets its tab now, seconds before it exists.
      if (tool.status === "pending" || tool.status === "in_progress") {
        followed.tools.add(tool.id);
        followed.pending.push(key);
        setWriting(key, { title: tool.subject, docId: null, failed: false });
        actions.openBeside(writingPath(key));
      }
    } else if (tool.status === "failed" && followed.pending.includes(key)) {
      followed.pending = followed.pending.filter((k) => k !== key);
      setWriting(key, { ...writings.get(key)!, failed: true });
    }
  }

  for (const page of state.pages) {
    if (followed.pages.has(page.id)) continue;
    followed.pages.add(page.id);
    if (page.change === "created") {
      requestReveal(page.id);
      const key = followed.pending.shift();
      // The placeholder's tab becomes the page; without one the page opens beside the chat.
      if (key) setWriting(key, { ...writings.get(key)!, docId: page.id });
      else actions.openBeside(actions.docPath(page.id));
    } else if (page.change === "edited" && followed.editedOpened < MAX_EDITED_OPENED) {
      followed.editedOpened += 1;
      actions.openBeside(actions.docPath(page.id));
    }
  }

  // The turn is over: a page that never came is not coming.
  if (state.status === "idle" || state.status === "error") {
    for (const key of followed.pending) setWriting(key, { ...writings.get(key)!, failed: true });
    followed.pending = [];
  }
}

// ---- A chat's own page

// How much of the reply being written the chat has shown (it paces what arrives in bursts), by
// chat. When the reply lands in the page having hardly been seen, the page reveals it instead.
const shownOfReply = new Map<string, number>();

export function noteReplyShown(chatId: string, shown: number, total: number): void {
  shownOfReply.set(chatId, total > 0 ? shown / total : 1);
}

// Whether text that just landed in the chat's page should be revealed there. Read once per
// landing: the next reply starts unseen.
export function takeRevealInPage(chatId: string): boolean {
  const ratio = shownOfReply.get(chatId) ?? 0;
  shownOfReply.delete(chatId);
  return ratio < 0.8;
}

// Pages that are chats with a live box under them (their editors reveal what the agent adds).
const openChats = new Map<string, number>();

export function chatOpened(chatId: string): () => void {
  openChats.set(chatId, (openChats.get(chatId) ?? 0) + 1);
  emit();
  return () => {
    const left = (openChats.get(chatId) ?? 1) - 1;
    if (left > 0) openChats.set(chatId, left);
    else openChats.delete(chatId);
    emit();
  };
}

export const isOpenChat = (docId: string) => openChats.has(docId);
