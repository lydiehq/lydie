// The agents service as the UI sees it: which agents this device can run, and the workspace's
// chats with them.
// Types and the service name only, so the web bundle imports it without Node.
import { defineService } from "@lydie/platform";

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

export type AgentsServiceContract = {
  requests: {
    agents: { input: null; output: AgentInfo[] };
    // This workspace's chats, the most recently used first.
    chats: { input: null; output: ChatSummary[] };
    create: { input: { agentId: string; options?: Record<string, string> }; output: ChatSummary };
    // Chooses one of an agent's options for a chat; a running agent is told at once.
    setOption: { input: { chatId: string; optionId: string; value: string }; output: null };
    rename: { input: { chatId: string; title: string }; output: null };
    remove: { input: { chatId: string }; output: null };
    messages: { input: { chatId: string }; output: ChatMessage[] };
    state: { input: { chatId: string }; output: ChatState };
    // Resolves once the message is in the chat and the turn has started; the turn itself is
    // followed on the `chat` stream.
    send: {
      input: { chatId: string; agentId: string; text: string; mentions?: ChatMention[] };
      output: null;
    };
    cancel: { input: { chatId: string }; output: null };
    // `optionId` null: dismissed (the agent is told the request was cancelled).
    permit: { input: { chatId: string; requestId: string; optionId: string | null }; output: null };
    // `key` null removes it.
    setKey: { input: { agentId: string; key: string | null }; output: AgentInfo[] };
  };
  streams: {
    // The list of chats, whenever it changes (the current one first).
    chats: { params: null; event: ChatSummary[] };
    // A chat's state, on every change (the current one first).
    chat: { params: { chatId: string }; event: ChatState };
    // A chat's messages, whenever one is added (the current ones first).
    messages: { params: { chatId: string }; event: ChatMessage[] };
  };
};

export const agentsService = defineService<AgentsServiceContract>("lydie-agents");

export function idleChat(chatId: string): ChatState {
  return {
    chatId,
    agentId: null,
    status: "idle",
    text: "",
    tools: [],
    pages: [],
    turn: null,
    permission: null,
    usage: null,
    error: null,
    sessionIds: [],
  };
}
