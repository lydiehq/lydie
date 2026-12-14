// Chats with coding agents: what the agents service (`@lydie/agents`) answers and what plugins see
// of it (`@lydie/plugin-api`'s `AgentsApi`). Types only.

export type AgentInfo = {
  id: string;
  name: string;
  // The environment variable an API key for it goes in (null: it has no such thing).
  keyName: string | null;
  // An API key is stored for it on this device (the key itself never leaves the main process).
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

export type ChatErrorKind = "not-installed" | "auth" | "failed";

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

// What a chat's agent is doing now. What was said is `messages`, apart.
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
  error: { kind: ChatErrorKind; message: string } | null;
  // The history sessions the agent's changes were recorded under (`history.undoSession`).
  sessionIds: string[];
};
