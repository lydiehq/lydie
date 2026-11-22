// Chats with agents (`app.services.agents`, the "agents" permission): the coding agents this
// device can run (Claude Code, Codex, …), each a process of its own that signs in by itself, and
// the workspace's chats with them. A chat is not a page: it is kept on this device, apart from
// the notes. Desktop folder windows only; elsewhere the service is absent.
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
  // What it lets a chat choose (its model, how hard it thinks), as it last reported them: empty
  // until it has run once on this device.
  options: ChatOption[];
  // The account or plan it runs on ("Claude Ultra"), when it has said: known once it has run.
  account: string | null;
};

// Something an agent lets a chat choose, with the agent's own names. `value` is its default.
export type ChatOption = {
  id: string;
  name: string;
  // "model", "thought_level", …, when the agent says.
  category: string | null;
  value: string;
  choices: { value: string; name: string; description: string | null }[];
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
  // The page it reads or changes, when its input names one by id.
  docId: string | null;
};

// A page the agent changed in this turn, in the order it first touched them. `rows`: how many
// pages it added to it, when the page is a collection (those are not listed themselves).
export type ChatPage = { id: string; change: "created" | "edited" | "trashed"; rows?: number };

export type ChatPermissionKind = "allow_once" | "allow_always" | "reject_once" | "reject_always";
// The agent asks before it does something; `options` are its own, in its order.
export type ChatPermission = {
  id: string;
  title: string;
  options: { id: string; name: string; kind: ChatPermissionKind }[];
};

// One thing said in a chat. An agent's turn can be several messages (it speaks, works, speaks).
export type ChatMessage = {
  id: string;
  role: "user" | "agent";
  text: string;
  at: number;
  // The pages the person pointed at in it ("@Meeting notes").
  mentions?: ChatMention[];
  // On the message that ends an agent's turn: the steps it took to get there. Such a message
  // can have no text, when the turn ended on a step.
  work?: ChatWork;
};

// What an agent did in a turn, kept with the chat: its steps, and how long they took.
export type ChatWork = { tools: ChatTool[]; startedAt: number; endedAt: number };

// A page, or one section of it, that a message points at.
export type ChatMention = { id: string; title: string; heading?: string | null };

// A chat as lists show it.
export type ChatSummary = {
  id: string;
  title: string;
  agentId: string;
  updatedAt: number;
  // What was chosen for it (`ChatOption.id` → value); what is not here is the agent's default.
  options: Record<string, string>;
};

// What a chat's agent is doing now. What was said is the chat's messages, apart.
export type ChatState = {
  chatId: string;
  // The agent the chat last ran with (null: nothing was sent since the app started).
  agentId: string | null;
  // starting: the agent's process is coming up. waiting: it asked for a permission.
  status: "idle" | "starting" | "working" | "waiting" | "error";
  // The message the agent is writing now; it joins the chat's messages when it is finished.
  text: string;
  // The tool calls of the current turn, or of the last one until the next message; oldest first.
  tools: ChatTool[];
  // The pages that turn changed.
  pages: ChatPage[];
  // When that turn started and ended (ms since the epoch; `endedAt` null while it runs).
  turn: { startedAt: number; endedAt: number | null } | null;
  permission: ChatPermission | null;
  // How much of the agent's context this chat fills (tokens), when the agent reports it.
  usage: { used: number; size: number } | null;
  error: { kind: "not-installed" | "auth" | "failed"; message: string } | null;
  // The history sessions the agent's changes were recorded under (`history.undoSession`).
  sessionIds: string[];
};

export type AgentsApi = {
  list(): Promise<AgentInfo[]>;
  // Stores an API key for an agent in the OS keychain, or removes it (null).
  setKey(agentId: string, key: string | null): Promise<AgentInfo[]>;
  // The workspace's chats, live, the most recently used first.
  chats: Observable<ChatSummary[]>;
  create(agentId: string, options?: Record<string, string>): Promise<ChatSummary>;
  // Chooses one of its agent's options for a chat (its model); a running agent is told at once.
  setOption(chatId: string, optionId: string, value: string): Promise<void>;
  rename(chatId: string, title: string): Promise<void>;
  // Stops its agent and deletes what was said.
  remove(chatId: string): Promise<void>;
  // What a chat's agent is doing, live; one object per chat.
  chat(chatId: string): Observable<ChatState>;
  // What was said in a chat, live; one object per chat.
  messages(chatId: string): Observable<ChatMessage[]>;
  // The same, once (a chat that is not on screen).
  read(chatId: string): Promise<ChatMessage[]>;
  // Adds the message to the chat and starts the agent's turn, which `chat` then follows.
  // `mentions`: the pages the text points at; the agent is given their ids.
  send(input: {
    chatId: string;
    agentId: string;
    text: string;
    mentions?: ChatMention[];
  }): Promise<void>;
  cancel(chatId: string): Promise<void>;
  // Answers `ChatState.permission`; null dismisses it.
  permit(chatId: string, requestId: string, optionId: string | null): Promise<void>;
};
