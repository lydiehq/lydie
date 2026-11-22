// Desktop local-folder windows: chats with agents, through the agents service in the main process
// (which starts the agents and writes the conversation into the page).
import { agentsService } from "@lydie/agents/service";
import type { AgentsServiceContract, ChatState } from "@lydie/agents/service";
import { serviceClient, toPlatformError } from "@lydie/platform";
import type { ServiceChannel, ServiceDefinition } from "@lydie/platform";
import type { Observable } from "@lydie/plugin-api";
import type { AgentsApi } from "@lydie/plugin-api/hosted";

const idle = (docId: string): ChatState => ({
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
});

// Null when the main process has no agents service (a shell older than this bundle).
export async function createAgentsApi(channel: ServiceChannel): Promise<AgentsApi | null> {
  const client = serviceClient(
    channel,
    agentsService as unknown as ServiceDefinition<AgentsServiceContract>,
  );
  try {
    await client.request("state", { docId: "00000000-0000-0000-0000-000000000000" });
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

  // One observable per page, following the main process only while something listens.
  const chats = new Map<string, Observable<ChatState>>();
  const chat = (docId: string): Observable<ChatState> => {
    let observable = chats.get(docId);
    if (observable) return observable;
    let state = idle(docId);
    let off: (() => void) | null = null;
    const listeners = new Set<() => void>();
    observable = {
      get: () => state,
      subscribe(listener) {
        listeners.add(listener);
        off ??= client.subscribe(
          "chat",
          { docId },
          (next) => {
            // A main process older than this bundle sends less: what is missing is empty.
            state = { ...idle(docId), ...next };
            for (const l of [...listeners]) l();
          },
          () => {},
        );
        return () => {
          listeners.delete(listener);
          if (listeners.size > 0) return;
          off?.();
          off = null;
        };
      },
    };
    chats.set(docId, observable);
    return observable;
  };

  return {
    list: () => plain(client.request("agents", null)),
    setKey: (agentId, key) => plain(client.request("setKey", { agentId, key })),
    chat,
    send: async (input) => void (await plain(client.request("send", input))),
    cancel: async (docId) => void (await plain(client.request("cancel", { docId }))),
    permit: async (docId, requestId, optionId) =>
      void (await plain(client.request("permit", { docId, requestId, optionId }))),
  };
}
