// Desktop local-folder windows: chats with agents, through the agents service in the main process
// (which starts the agents and keeps the chats).
import { agentsService } from "@lydie/agents/service";
import type {
  AgentsServiceContract,
  ChatMessage,
  ChatState,
  ChatSummary,
} from "@lydie/agents/service";
import { serviceClient, toPlatformError } from "@lydie/platform";
import type { ServiceChannel, ServiceDefinition } from "@lydie/platform";
import type { Observable } from "@lydie/plugin-api";
import type { AgentsApi } from "@lydie/plugin-api/hosted";

const idle = (chatId: string): ChatState => ({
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
});

// A value the main process streams, followed only while something listens. `get` keeps returning
// the last value it sent (one object, so it is stable for useSyncExternalStore).
function streamed<T>(
  initial: T,
  subscribe: (listener: (value: T) => void) => () => void,
  merge: (next: T) => T = (next) => next,
): Observable<T> {
  let value = initial;
  let off: (() => void) | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener) {
      listeners.add(listener);
      off ??= subscribe((next) => {
        value = merge(next);
        for (const l of [...listeners]) l();
      });
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        off?.();
        off = null;
      };
    },
  };
}

// Null when the main process has no agents service (a shell older than this bundle).
export async function createAgentsApi(channel: ServiceChannel): Promise<AgentsApi | null> {
  const client = serviceClient(
    channel,
    agentsService as unknown as ServiceDefinition<AgentsServiceContract>,
  );
  try {
    await client.request("chats", null);
  } catch {
    return null;
  }
  // The service's errors without the transport's code prefix: they are shown to the person.
  const plain = async <T>(request: Promise<T>): Promise<T> => {
    try {
      return await request;
    } catch (error) {
      throw new Error(toPlatformError(error).detail);
    }
  };
  const quiet = () => {};

  // One observable per chat.
  const cached = <T>(make: (chatId: string) => Observable<T>) => {
    const made = new Map<string, Observable<T>>();
    return (chatId: string) => {
      let observable = made.get(chatId);
      if (!observable) made.set(chatId, (observable = make(chatId)));
      return observable;
    };
  };

  return {
    list: () => plain(client.request("agents", null)),
    setKey: (agentId, key) => plain(client.request("setKey", { agentId, key })),
    chats: streamed<ChatSummary[]>([], (listener) =>
      client.subscribe("chats", null, listener, quiet),
    ),
    create: (agentId, options) =>
      plain(client.request("create", { agentId, ...(options ? { options } : {}) })),
    setOption: async (chatId, optionId, value) =>
      void (await plain(client.request("setOption", { chatId, optionId, value }))),
    rename: async (chatId, title) =>
      void (await plain(client.request("rename", { chatId, title }))),
    remove: async (chatId) => void (await plain(client.request("remove", { chatId }))),
    chat: cached((chatId) =>
      streamed(
        idle(chatId),
        (listener) => client.subscribe("chat", { chatId }, listener, quiet),
        // A main process older than this bundle sends less: what is missing is empty.
        (next) => ({ ...idle(chatId), ...next }),
      ),
    ),
    messages: cached((chatId) =>
      streamed<ChatMessage[]>([], (listener) =>
        client.subscribe("messages", { chatId }, listener, quiet),
      ),
    ),
    read: (chatId) => plain(client.request("messages", { chatId })),
    send: async (input) => void (await plain(client.request("send", input))),
    cancel: async (chatId) => void (await plain(client.request("cancel", { chatId }))),
    permit: async (chatId, requestId, optionId) =>
      void (await plain(client.request("permit", { chatId, requestId, optionId }))),
  };
}
