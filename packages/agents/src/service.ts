// The agents service as the UI sees it: which agents this device can run, and the workspace's
// chats with them.
// Types and the service name only, so the web bundle imports it without Node.
import { defineService } from "@lydie/platform";
import type { AgentInfo, ChatMention, ChatMessage, ChatState, ChatSummary } from "@lydie/platform";

export type {
  AgentInfo,
  ChatErrorKind,
  ChatMention,
  ChatMessage,
  ChatOption,
  ChatPage,
  ChatPermission,
  ChatPermissionKind,
  ChatState,
  ChatSummary,
  ChatTool,
  ChatToolStatus,
  ChatWork,
} from "@lydie/platform";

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
