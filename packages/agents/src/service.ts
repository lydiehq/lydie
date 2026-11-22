// The agents service as the UI sees it: which agents this device can run, and one chat per page.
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

export type ChatErrorKind = "not-installed" | "auth" | "failed";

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
  error: { kind: ChatErrorKind; message: string } | null;
  // The history sessions the agent's changes were recorded under (`history.undoSession`).
  sessionIds: string[];
};

export type AgentsServiceContract = {
  requests: {
    agents: { input: null; output: AgentInfo[] };
    state: { input: { docId: string }; output: ChatState };
    // Resolves once the message is in the page and the turn has started; the turn itself is
    // followed on the `chat` stream.
    send: { input: { docId: string; agentId: string; text: string }; output: null };
    cancel: { input: { docId: string }; output: null };
    // `optionId` null: dismissed (the agent is told the request was cancelled).
    permit: { input: { docId: string; requestId: string; optionId: string | null }; output: null };
    // `key` null removes it.
    setKey: { input: { agentId: string; key: string | null }; output: AgentInfo[] };
  };
  streams: {
    // The chat's state, on every change (the current one first).
    chat: { params: { docId: string }; event: ChatState };
  };
};

export const agentsService = defineService<AgentsServiceContract>("lydie-agents");

export function idleChat(docId: string): ChatState {
  return {
    docId,
    agentId: null,
    status: "idle",
    text: "",
    tools: [],
    pages: [],
    turn: null,
    permission: null,
    error: null,
    sessionIds: [],
  };
}
