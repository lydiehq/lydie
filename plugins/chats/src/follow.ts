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

// When a reveal was last asked for, for any page.
let lastReveal = 0;
// The chat whose agent last turned to each page, for its caret.
const chatOfPage = new Map<string, string>();

export function requestReveal(docId: string, now = Date.now(), chatId: string | null = null) {
  reveals.set(docId, now);
  if (chatId) chatOfPage.set(docId, chatId);
  lastReveal = now;
  emit();
}

export const pageChat = (docId: string): string | null => chatOfPage.get(docId) ?? null;

// Pages an agent is reading, until when: its caret looks in on one that is open. A read is over
// in a moment, so it counts for a little longer than it takes.
const reading = new Map<string, number>();
const READ_MS = 1400;

export function noteReading(docId: string, chatId: string, now = Date.now()) {
  reading.set(docId, now + READ_MS);
  if (chatOfPage.get(docId) === chatId) return;
  chatOfPage.set(docId, chatId);
  emit();
}

export const isReading = (docId: string, now = Date.now()) => (reading.get(docId) ?? 0) > now;

// A page is about to open for its reveal: an editor made in this moment starts with its text
// hidden, so the text is never shown whole for a frame and then taken away again.
export const revealArmed = (now = Date.now()) => now - lastReveal < 2500;

export function revealRequested(docId: string, now = Date.now()): boolean {
  const at = reveals.get(docId);
  if (at === undefined) return false;
  if (now - at <= REVEAL_WINDOW_MS) return true;
  reveals.delete(docId);
  return false;
}

// Pages an agent is editing right now: an editor that shows one plays the change when it lands
// (the old passage dims and gives way, the new one is written in). By page, until when.
const editing = new Map<string, number>();
// After the call is over, a change may still be on its way to the editor for this long.
const EDIT_LANDS_MS = 1500;

export function armEdit(docId: string, chatId: string | null, now = Date.now()) {
  editing.set(docId, now + 120_000);
  if (chatId) chatOfPage.set(docId, chatId);
  emit();
}

export function disarmEdit(docId: string, now = Date.now()) {
  if (!editing.has(docId)) return;
  editing.set(docId, now + EDIT_LANDS_MS);
  setTimeout(emit, EDIT_LANDS_MS + 20);
}

export function editArmed(docId: string, now = Date.now()): boolean {
  const until = editing.get(docId);
  if (until === undefined) return false;
  if (now <= until) return true;
  editing.delete(docId);
  return false;
}

const READS = new Set(["fetch_doc", "get_database", "query_database"]);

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
  // The pages its running edits are on, by call; and the pages opened beside this turn.
  editing: Map<string, string>;
  opened: Set<string>;
};

export const newFollowed = (): Followed => ({
  turn: null,
  tools: new Set(),
  pages: new Set(),
  pending: [],
  editedOpened: 0,
  editing: new Map(),
  opened: new Set(),
});

// Kept here, not in the chat's component: opening a pane beside the chat remounts it, and what
// it had acted on must outlive that.
const chats = new Map<string, Followed>();

// Follows a chat's agent, given the chat's newest state. `enabled` false: nothing is opened, and
// what happens meanwhile is not opened later either.
export function followChat(state: ChatState, enabled: boolean, actions: FollowActions): void {
  let followed = chats.get(state.chatId);
  if (!followed) {
    // What had happened before this page was first opened is not replayed.
    followed = newFollowed();
    chats.set(state.chatId, followed);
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
  followed.editing = new Map();
  followed.opened = new Set();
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
    followed.editing = new Map();
    followed.opened = new Set();
  }

  // An edit names its page before it says what changes (the agent is still writing that): the
  // page opens beside now, and its editor is told a change is coming.
  for (const tool of state.tools) {
    const running = tool.status === "pending" || tool.status === "in_progress";
    if (tool.name === "update_doc" && tool.docId && running && !followed.editing.has(tool.id)) {
      followed.editing.set(tool.id, tool.docId);
      armEdit(tool.docId, state.chatId);
      if (!followed.opened.has(tool.docId) && followed.editedOpened < MAX_EDITED_OPENED) {
        followed.editedOpened += 1;
        followed.opened.add(tool.docId);
        actions.openBeside(actions.docPath(tool.docId));
      }
    } else if (!running && followed.editing.has(tool.id)) {
      disarmEdit(followed.editing.get(tool.id)!);
      followed.editing.delete(tool.id);
    }
    // A page it reads: its caret looks in there, if the page is open.
    if (running && tool.docId && READS.has(tool.name ?? "")) noteReading(tool.docId, state.chatId);
  }

  // Pages first: a page it edited opens before the tab of the one it starts writing in the same
  // moment, which is the one to be looking at.
  for (const page of state.pages) {
    if (followed.pages.has(page.id)) continue;
    followed.pages.add(page.id);
    if (page.change === "created") {
      requestReveal(page.id, Date.now(), state.chatId);
      const key = followed.pending.shift();
      // The placeholder's tab becomes the page; without one the page opens beside the chat.
      if (key) setWriting(key, { ...writings.get(key)!, docId: page.id });
      else actions.openBeside(actions.docPath(page.id));
    } else if (
      page.change === "edited" &&
      !followed.opened.has(page.id) &&
      followed.editedOpened < MAX_EDITED_OPENED
    ) {
      followed.editedOpened += 1;
      followed.opened.add(page.id);
      actions.openBeside(actions.docPath(page.id));
    }
  }

  for (const tool of state.tools) {
    const key = writingKey(state.chatId, tool.id);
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

  // The turn is over: a page that never came is not coming.
  if (state.status === "idle" || state.status === "error") {
    for (const key of followed.pending) setWriting(key, { ...writings.get(key)!, failed: true });
    followed.pending = [];
  }
}
