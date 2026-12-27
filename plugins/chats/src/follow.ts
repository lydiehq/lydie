// Following an agent as it works: the page it is about to write gets a tab beside the chat while
// the agent is still composing it, and the text is revealed there when it lands. Module state,
// shared by the chat (which sees the agent's calls), the placeholder view and the editors.
import type { ChatState } from "@lydie/plugin-api/hosted";

// A page an agent is writing. "landed": the page exists, and the placeholder's tab goes to it;
// "failed": the call failed or the turn ended without the page.
export type Writing =
  | { status: "pending"; title: string }
  | { status: "landed"; title: string; docId: string }
  | { status: "failed"; title: string };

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

// Only a placeholder still waiting moves on: one that landed or failed stays so.
function settleWriting(key: string, next: { docId: string } | { failed: true }) {
  const writing = writings.get(key);
  if (writing?.status !== "pending") return;
  setWriting(
    key,
    "docId" in next
      ? { status: "landed", title: writing.title, docId: next.docId }
      : { status: "failed", title: writing.title },
  );
}

// The placeholder's tab has gone to its page: nothing reads it any more.
export function forgetWriting(key: string) {
  if (writings.get(key)?.status === "landed") writings.delete(key);
}

// Entries in `reveals` and `editing` end at a time; this removes each then and tells the editors,
// so what they read changes only with an emit.
const expiries = new Map<string, ReturnType<typeof setTimeout>>();
function expireAt(map: Map<string, number>, name: string, id: string, until: number) {
  const key = `${name}:${id}`;
  const previous = expiries.get(key);
  if (previous) clearTimeout(previous);
  expiries.set(
    key,
    setTimeout(
      () => {
        expiries.delete(key);
        if (map.get(id) !== until) return;
        map.delete(id);
        emit();
      },
      Math.max(0, until - Date.now()) + 20,
    ),
  );
}

// An editor that starts showing the page within this long of its arrival reveals it.
export const REVEAL_WINDOW_MS = 8000;

// When a reveal was last asked for, for any page.
let lastReveal = 0;

export function requestReveal(docId: string, now = Date.now()) {
  reveals.set(docId, now);
  lastReveal = now;
  expireAt(reveals, "reveal", docId, now);
  emit();
}

// A page is about to open for its reveal: an editor made in this moment starts with its text
// hidden, so the text is never shown whole for a frame and then taken away again.
export const revealArmed = (now = Date.now()) => now - lastReveal < 2500;

export function revealRequested(docId: string, now = Date.now()): boolean {
  const at = reveals.get(docId);
  return at !== undefined && now - at <= REVEAL_WINDOW_MS;
}

// Pages an agent is editing right now: an editor that shows one plays the change when it lands
// (the old passage dims and gives way, the new one is written in). By page, until when.
const editing = new Map<string, number>();
// After the call is over, a change may still be on its way to the editor for this long.
const EDIT_LANDS_MS = 1500;

const EDIT_ARMED_MS = 120_000;

function armUntil(docId: string, until: number) {
  editing.set(docId, until);
  expireAt(editing, "edit", docId, until);
  emit();
}

export function armEdit(docId: string, now = Date.now()) {
  armUntil(docId, now + EDIT_ARMED_MS);
}

export function disarmEdit(docId: string, now = Date.now()) {
  if (!editing.has(docId)) return;
  armUntil(docId, now + EDIT_LANDS_MS);
}

export function editArmed(docId: string, now = Date.now()): boolean {
  const until = editing.get(docId);
  return until !== undefined && now <= until;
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
  // Placeholders waiting for their page (by call), oldest first.
  pending: { key: string; toolId: string }[];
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
  endEdits(followed);
  followed.turn = state.turn?.startedAt ?? null;
  followed.tools = new Set(state.tools.map((tool) => tool.id));
  followed.pages = new Set(state.pages.map((page) => page.id));
  followed.pending = [];
  followed.editedOpened = 0;
  followed.editing = new Map();
  followed.opened = new Set();
}

// Edits it was told of that will not be reported on any more: their editors stop waiting.
function endEdits(followed: Followed) {
  for (const docId of followed.editing.values()) disarmEdit(docId);
  followed.editing = new Map();
}

// Acts on what is new in `state` since the last call for this chat.
export function follow(state: ChatState, followed: Followed, actions: FollowActions): void {
  const turn = state.turn?.startedAt ?? null;
  if (turn !== followed.turn) {
    endEdits(followed);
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
      armEdit(tool.docId);
      if (!followed.opened.has(tool.docId) && followed.editedOpened < MAX_EDITED_OPENED) {
        followed.editedOpened += 1;
        followed.opened.add(tool.docId);
        actions.openBeside(actions.docPath(tool.docId));
      }
    } else if (!running) {
      const docId = followed.editing.get(tool.id);
      if (docId === undefined) continue;
      disarmEdit(docId);
      followed.editing.delete(tool.id);
    }
  }

  const done = new Set(state.tools.filter((t) => t.status === "completed").map((t) => t.id));
  // Pages first: a page it edited opens before the tab of the one it starts writing in the same
  // moment, which is the one to be looking at.
  for (const page of state.pages) {
    if (followed.pages.has(page.id)) continue;
    followed.pages.add(page.id);
    if (page.change === "created") {
      requestReveal(page.id);
      // Its placeholder is the one whose call has finished (calls finish in any order); the
      // oldest waiting one when the state does not say yet.
      const index = followed.pending.findIndex((p) => done.has(p.toolId));
      const [placeholder] = followed.pending.splice(index === -1 ? 0 : index, 1);
      // The placeholder's tab becomes the page; without one the page opens beside the chat.
      if (placeholder) settleWriting(placeholder.key, { docId: page.id });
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
        followed.pending.push({ key, toolId: tool.id });
        setWriting(key, { status: "pending", title: tool.subject });
        actions.openBeside(writingPath(key));
      }
    } else if (tool.status === "failed" && followed.pending.some((p) => p.key === key)) {
      followed.pending = followed.pending.filter((p) => p.key !== key);
      settleWriting(key, { failed: true });
    }
  }

  // The turn is over: a page that never came is not coming.
  if (state.status === "idle" || state.status === "error") {
    for (const { key } of followed.pending) settleWriting(key, { failed: true });
    followed.pending = [];
    endEdits(followed);
  }
}
