// Chats with agents (`app.services.agents`, the "agents" permission): the coding agents this
// device can run (Claude Code, Codex, …), each a process of its own that signs in by itself, and
// one conversation per page. Desktop folder windows only; elsewhere the service is absent.
import type { Observable } from "./hosted.ts";

export type AgentInfo = {
  id: string;
  name: string;
  // The environment variable an API key for it goes in (null: it takes none).
  keyName: string | null;
  // An API key is stored for it on this device. The key itself is never readable from here.
  hasKey: boolean;
  // How to sign in to it with an account or subscription instead of a key.
  signIn: string;
};

export type ChatToolStatus = "pending" | "in_progress" | "completed" | "failed";
export type ChatTool = {
  id: string;
  // The agent's own words for the call ("lydie: create_doc", "Read file").
  title: string;
  status: ChatToolStatus;
  // The tool's name without its server's prefix ("create_doc"), when the agent names it.
  name: string | null;
  // What the call is about, read from its input as it arrives: a page's title, a search's query.
  subject: string | null;
};

// A page the agent changed in this turn, in the order it first touched them.
export type ChatPage = { id: string; change: "created" | "edited" | "trashed" };

export type ChatPermissionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";
// The agent asks before it does something; `options` are its own, in its order.
export type ChatPermission = {
  id: string;
  title: string;
  options: { id: string; name: string; kind: ChatPermissionKind }[];
};

export type ChatState = {
  docId: string;
  // The agent the chat last ran with (null: nothing was sent since the app started).
  agentId: string | null;
  // starting: the agent's process is coming up. waiting: it asked for a permission.
  status: "idle" | "starting" | "working" | "waiting" | "error";
  // The message the agent is writing now; it moves into the page when it is finished.
  text: string;
  // The tool calls of the current turn, or of the last one until the next message; oldest first.
  tools: ChatTool[];
  // The pages that turn changed.
  pages: ChatPage[];
  // When that turn started and ended (ms since the epoch; `endedAt` null while it runs).
  turn: { startedAt: number; endedAt: number | null } | null;
  permission: ChatPermission | null;
  error: { kind: "not-installed" | "auth" | "failed"; message: string } | null;
  // The history sessions the agent's changes were recorded under (`history.undoSession`).
  sessionIds: string[];
};

export type AgentsApi = {
  list(): Promise<AgentInfo[]>;
  // Stores an API key for an agent in the OS keychain, or removes it (null).
  setKey(agentId: string, key: string | null): Promise<AgentInfo[]>;
  // The page's chat, live; one object per page.
  chat(docId: string): Observable<ChatState>;
  // Adds the message to the page and starts the agent's turn, which `chat` then follows.
  send(input: { docId: string; agentId: string; text: string }): Promise<void>;
  cancel(docId: string): Promise<void>;
  // Answers `ChatState.permission`; null dismisses it.
  permit(docId: string, requestId: string, optionId: string | null): Promise<void>;
};
