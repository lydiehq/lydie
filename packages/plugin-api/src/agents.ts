// Chats with agents (`app.services.agents`, the "agents" permission): the coding agents this
// device can run (Claude Code, Codex, …), each a process of its own that signs in by itself, and
// the workspace's chats with them. A chat is not a page: it is kept on this device, apart from
// the notes. Desktop folder windows only; elsewhere the service is absent.
import type { AgentInfo, ChatMention, ChatMessage, ChatState, ChatSummary } from "@lydie/platform";

import type { Observable } from "./hosted.ts";

export type {
  AgentInfo,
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

export type AgentsApi = {
  list(): Promise<AgentInfo[]>;
  // The ids of the agents found on this device: their command is on its PATH, and nothing else
  // is looked at. Slower than `list`, which does not wait for it.
  installed(): Promise<string[]>;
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
