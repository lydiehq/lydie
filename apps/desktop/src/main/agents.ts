// Chats with agents in local-folder windows: the agents service (`@lydie/agents`) over the calling
// window's vault. Each chat's agent gets an MCP server of its own on 127.0.0.1, with a token that
// lives only in this process, so the folder's MCP toggle (Settings) is left as the person set it.
// Electron-free so it is unit-tested directly.
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

import type { AgentDef, AgentManager, ChatHost, ChatMcp, WorkspaceChange } from "@lydie/agents";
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
export async function chatDirectory(dataDir: string, docId: string): Promise<string> {
  const dir = join(dataDir, "agents", docId);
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
      return { sessionId, docId: event.data.document.id, change: "created" };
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

export function chatHost(host: VaultHost, startMcp: StartMcp = startChatMcp): ChatHost {
  return {
    key: host.folder,
    workspace: basename(host.folder),
    async transcript(docId) {
      const [row] = await host.backend.query("doc.get", { id: docId, includeBody: true });
      if (!row) throw new Error("This page no longer exists");
      return row.body?.markdown ?? "";
    },
    // The conversation is the person's page, written as them and kept off their undo stack: what
    // the agent does to other pages goes through MCP as the agent.
    async append(docId, markdown) {
      await host.indexed;
      await host.backend.execute(
        "doc.updateBody",
        { id: docId, edits: [{ type: "append", newStr: markdown }] },
        { history: false },
      );
    },
    async mcp() {
      const token = randomBytes(32).toString("base64url");
      return { ...(await startMcp(host, token)), token };
    },
    changes(listener) {
      return host.vault.subscribe((events) => {
        for (const event of events) {
          const change = workspaceChange(event);
          if (change) listener(change);
        }
      });
    },
  };
}

const docId = z.string().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
const agentId = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const chat = z.object({ docId });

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
          cwd: (docId) => chatDirectory(options.dataDir, docId),
          // No keychain (a Linux session without one): agents still run on their own sign-in.
          key: (agentId) => options.secrets.get(agentKeySecret(agentId)).catch(() => null),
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
  services.register<AgentsServiceContract>(agentsService, {
    requests: {
      agents: { input: z.null(), handle: async () => (await agents.manager()).agents() },
      state: { input: chat, handle: async ({ docId }) => (await agents.manager()).state(docId) },
      send: {
        input: z.object({ docId, agentId, text: z.string().min(1).max(200_000) }),
        handle: (input, caller) =>
          said(async () => {
            const [manager, host] = await Promise.all([agents.manager(), hostFor(caller)]);
            await manager.send(host, input);
            return null;
          }),
      },
      cancel: {
        input: chat,
        async handle({ docId }) {
          (await agents.manager()).cancel(docId);
          return null;
        },
      },
      permit: {
        input: z.object({
          docId,
          requestId: z.string().min(1).max(40),
          optionId: z.string().min(1).max(200).nullable(),
        }),
        async handle({ docId, requestId, optionId }) {
          (await agents.manager()).permit(docId, requestId, optionId);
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
      chat: {
        params: chat,
        subscribe({ docId }, emit) {
          let off: (() => void) | null = null;
          let closed = false;
          void agents.manager().then((manager) => {
            if (!closed) off = manager.subscribe(docId, emit);
          });
          return () => {
            closed = true;
            off?.();
          };
        },
      },
    },
  });
}
