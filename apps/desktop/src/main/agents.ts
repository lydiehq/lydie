// Chats with agents in local-folder windows: the agents service (`@lydie/agents`) over the calling
// window's vault. Each chat's agent gets an MCP server of its own on 127.0.0.1, with a token that
// lives only in this process, so the folder's MCP toggle (Settings) is left as the person set it.
// Electron-free so it is unit-tested directly.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type {
  AgentDef,
  AgentManager,
  AgentManagerOptions,
  ChatHost,
  ChatMcp,
  WorkspaceChange,
} from "@lydie/agents";
import { agentsService } from "@lydie/agents/service";
import type { AgentsServiceContract } from "@lydie/agents/service";
import type { LydieEvent } from "@lydie/contract";
import { PlatformError } from "@lydie/platform";
import { z } from "zod";

import type { ServiceCaller, ServiceRegistry } from "./services.ts";
import type { VaultHost } from "./vaults.ts";

// Where an agent's API key is kept in the keychain-backed secret store.
export const agentKeySecret = (agentId: string) => `agent-key:${agentId}`;

// The directory a chat's agent starts in: empty, outside the folder, so the agent reaches the
// notes through MCP (recorded, shown as suggestions, undoable) and not as files.
export async function chatDirectory(dataDir: string, chatId: string): Promise<string> {
  const dir = join(dataDir, "agents", chatId);
  await mkdir(dir, { recursive: true });
  return dir;
}

// LYDIE_AGENTS (unpackaged only): a JSON list of agents to offer instead of the built-in ones, so
// the end-to-end tests chat with a scripted agent.
export function agentsFromEnv(value: string | undefined): AgentDef[] | undefined {
  if (!value) return undefined;
  const parsed = z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        command: z.string().min(1),
        args: z.array(z.string()),
        env: z.record(z.string(), z.string()).optional(),
        keyEnv: z.string().nullable(),
        signIn: z.string(),
      }),
    )
    .safeParse(JSON.parse(value));
  if (!parsed.success) throw new Error(`LYDIE_AGENTS: ${parsed.error.issues[0]?.message}`);
  return parsed.data.map(({ env, ...agent }) => ({ ...agent, ...(env ? { env } : {}) }));
}

export type StartMcp = (host: VaultHost, token: string) => Promise<Omit<ChatMcp, "token">>;

// The MCP SDK and its HTTP server load with the first chat (`@lydie/mcp-local` is a chunk).
export const startChatMcp: StartMcp = async (host, token) => {
  const { startHttpMcp, vaultWorkspace } = await import("@lydie/mcp-local");
  const server = await startHttpMcp({
    runtime: host.vault.runtime,
    workspace: vaultWorkspace(host.vault),
    token,
  });
  return { url: server.url, sessions: () => server.sessions(), close: () => server.close() };
};

// What an agent session did to a page, if the event is one: a chat follows its agent with these.
export function workspaceChange(event: LydieEvent): WorkspaceChange | null {
  if (!event.sessionId) return null;
  const { sessionId } = event;
  switch (event.type) {
    case "doc.created":
      return {
        sessionId,
        docId: event.data.document.id,
        change: "created",
        rowOf: event.data.document.parentId,
      };
    case "doc.bodyUpdated":
    case "doc.renamed":
    case "doc.propertiesChanged":
      return { sessionId, docId: event.data.id, change: "edited" };
    case "doc.deleted":
      return { sessionId, docId: event.data.id, change: "trashed" };
    default:
      return null;
  }
}

// Where a folder's chats are kept: the person's data folder, not the folder itself (chats are not
// notes, and `.lydie/` is meant to be synced). Found by the folder's identity, as its database is:
// on Windows `c:\notes` and `C:\Notes` are one folder with one history.
export async function chatsDirectory(dataDir: string, folder: string): Promise<string> {
  // Loaded already: a chat needs an open folder.
  const { canonicalFolder } = await import("@lydie/bridge-fs");
  const hash = createHash("sha256").update(canonicalFolder(folder)).digest("hex").slice(0, 24);
  return join(dataDir, "chats", hash);
}

export async function chatHost(
  host: VaultHost,
  dataDir: string,
  startMcp: StartMcp = startChatMcp,
): Promise<ChatHost> {
  const { createFileChatStore } = await import("@lydie/agents");
  return {
    key: host.folder,
    workspace: basename(host.folder),
    store: createFileChatStore(await chatsDirectory(dataDir, host.folder)),
    async mcp() {
      const token = randomBytes(32).toString("base64url");
      return { ...(await startMcp(host, token)), token };
    },
    changes(listener) {
      // Whether a page is a collection, asked once per page: a page made in one is its row.
      const collections = new Map<string, Promise<boolean>>();
      const isCollection = (id: string) => {
        let known = collections.get(id);
        if (!known) {
          known = host.backend.query("database.get", { id }).then(
            (rows) => rows.length > 0,
            () => false,
          );
          collections.set(id, known);
        }
        return known;
      };
      // In the order they happened, though some wait for that answer.
      let order: Promise<void> = Promise.resolve();
      let listening = true;
      const off = host.vault.subscribe((events) => {
        for (const event of events) {
          const change = workspaceChange(event);
          if (!change) continue;
          const parent = change.rowOf ?? null;
          order = order.then(async () => {
            const rowOf = parent && (await isCollection(parent)) ? parent : null;
            if (listening) listener({ ...change, rowOf });
          });
        }
      });
      return () => {
        listening = false;
        off();
      };
    },
  };
}

const chatId = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const agentId = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const chat = z.object({ chatId });
const optionKey = z.string().min(1).max(100);
const optionValue = z.string().min(1).max(200);
const chosen = z.record(optionKey, optionValue);

// What went wrong, for the person: the window shows the message as it is (`PlatformError.detail`).
async function said<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw new PlatformError("unavailable", error instanceof Error ? error.message : String(error));
  }
}

// The keychain-backed store (`SecretStore`), as far as agents need it.
export type AgentSecrets = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

// What agents last said they offer (their models), so a chat can pick before its agent starts.
// A file that is missing or unreadable is an empty cache.
export function optionsCache(file: string): NonNullable<AgentManagerOptions["optionsCache"]> {
  return {
    async read() {
      try {
        const value: unknown = JSON.parse(await readFile(file, "utf8"));
        return value && typeof value === "object" ? (value as Record<string, never>) : {};
      } catch {
        return {};
      }
    },
    async write(all) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(all), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    },
  };
}

export type Agents = {
  // Made on first use: nothing of `@lydie/agents` is evaluated before a chat is opened.
  manager(): Promise<AgentManager>;
  // A folder's vault is closing: its agents stop first.
  closeWorkspace(folder: string): Promise<void>;
};

export function createAgents(options: {
  dataDir: string;
  version: string;
  secrets: AgentSecrets;
  // Instead of the built-in agents (tests).
  agents?: readonly AgentDef[];
}): Agents {
  let manager: Promise<AgentManager> | null = null;
  return {
    manager() {
      manager ??= import("@lydie/agents").then(({ createAgentManager }) =>
        createAgentManager({
          client: { name: "lydie", version: options.version },
          ...(options.agents ? { agents: options.agents } : {}),
          cwd: (chatId) => chatDirectory(options.dataDir, chatId),
          // No keychain (a Linux session without one): agents still run on their own sign-in.
          key: (agentId) => options.secrets.get(agentKeySecret(agentId)).catch(() => null),
          optionsCache: optionsCache(join(options.dataDir, "agents", "options.json")),
        }),
      );
      return manager;
    },
    async closeWorkspace(folder) {
      await (await manager)?.closeWorkspace(folder);
    },
  };
}

export function registerAgentsService(
  services: ServiceRegistry,
  agents: Agents,
  hostFor: (caller: ServiceCaller) => Promise<ChatHost>,
  secrets: AgentSecrets,
): void {
  // A stream that needs the manager, and maybe the window's workspace, before it can start.
  const later =
    <P, E>(
      start: (
        params: P,
        emit: (event: E) => void,
        manager: AgentManager,
        caller: ServiceCaller,
      ) => Promise<() => void> | (() => void),
    ) =>
    (params: P, emit: (event: E) => void, caller: ServiceCaller) => {
      let off: (() => void) | null = null;
      let closed = false;
      void agents
        .manager()
        .then((manager) => start(params, emit, manager, caller))
        .then(
          (stop) => {
            if (closed) stop();
            else off = stop;
          },
          (error: unknown) => console.error("[agents]", error),
        );
      return () => {
        closed = true;
        off?.();
      };
    };
  const withHost = async (caller: ServiceCaller) =>
    Promise.all([agents.manager(), hostFor(caller)]);

  services.register<AgentsServiceContract>(agentsService, {
    requests: {
      agents: { input: z.null(), handle: async () => (await agents.manager()).agents() },
      chats: {
        input: z.null(),
        handle: (_, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            return manager.chats(host);
          }),
      },
      create: {
        input: z.object({ agentId, options: chosen.optional() }),
        handle: ({ agentId, options }, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            return manager.create(host, { agentId, ...(options ? { options } : {}) });
          }),
      },
      setOption: {
        input: z.object({ chatId, optionId: optionKey, value: optionValue }),
        handle: ({ chatId, optionId, value }, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            await manager.setOption(host, chatId, optionId, value);
            return null;
          }),
      },
      rename: {
        input: z.object({ chatId, title: z.string().max(200) }),
        handle: ({ chatId, title }, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            await manager.rename(host, chatId, title);
            return null;
          }),
      },
      remove: {
        input: chat,
        handle: ({ chatId }, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            await manager.remove(host, chatId);
            return null;
          }),
      },
      messages: {
        input: chat,
        handle: ({ chatId }, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            return manager.messages(host, chatId);
          }),
      },
      state: { input: chat, handle: async ({ chatId }) => (await agents.manager()).state(chatId) },
      send: {
        input: z.object({
          chatId,
          agentId,
          text: z.string().min(1).max(200_000),
          mentions: z
            .array(
              z.object({
                id: chatId,
                title: z.string().max(300),
                heading: z.string().max(300).nullable().optional(),
              }),
            )
            .max(50)
            .optional(),
        }),
        handle: (input, caller) =>
          said(async () => {
            const [manager, host] = await withHost(caller);
            const { mentions, ...message } = input;
            await manager.send(host, { ...message, ...(mentions ? { mentions } : {}) });
            return null;
          }),
      },
      cancel: {
        input: chat,
        async handle({ chatId }) {
          (await agents.manager()).cancel(chatId);
          return null;
        },
      },
      permit: {
        input: z.object({
          chatId,
          requestId: z.string().min(1).max(40),
          optionId: z.string().min(1).max(200).nullable(),
        }),
        async handle({ chatId, requestId, optionId }) {
          (await agents.manager()).permit(chatId, requestId, optionId);
          return null;
        },
      },
      setKey: {
        input: z.object({ agentId, key: z.string().trim().min(1).max(500).nullable() }),
        handle: ({ agentId, key }) =>
          said(async () => {
            const manager = await agents.manager();
            if (!(await manager.agents()).some((a) => a.id === agentId && a.keyName)) {
              throw new Error(`${agentId} takes no API key`);
            }
            if (key === null) await secrets.delete(agentKeySecret(agentId));
            else await secrets.set(agentKeySecret(agentId), key);
            return manager.agents();
          }),
      },
    },
    streams: {
      chats: {
        params: z.null(),
        subscribe: later(async (_, emit, manager, caller) =>
          manager.subscribeChats(await hostFor(caller), emit),
        ),
      },
      chat: {
        params: chat,
        subscribe: later(({ chatId }, emit, manager) => manager.subscribe(chatId, emit)),
      },
      messages: {
        params: chat,
        subscribe: later(async ({ chatId }, emit, manager, caller) =>
          manager.subscribeMessages(await hostFor(caller), chatId, emit),
        ),
      },
    },
  });
}
