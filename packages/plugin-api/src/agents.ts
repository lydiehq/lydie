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
export type ChatTool = { id: string; title: string; status: ChatToolStatus };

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
  // The current turn's tool calls, oldest first.
  tools: ChatTool[];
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
