// Chats with agents, one per page. A chat starts the agent's process on its first message, gives
// it an MCP server for the workspace (so everything it changes is recorded under an agent session
// and can be undone), streams its turn as `ChatState`, and appends what was said to the page.
// Nothing here knows Electron or the database: the host passes both in (`ChatHost`).
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

import { AcpError, AUTH_REQUIRED, connectAcp, methodNotFound } from "./acp.ts";
import type { AcpConnection } from "./acp.ts";
import { BUILT_IN_AGENTS } from "./agents.ts";
import type { AgentDef } from "./agents.ts";
import { terminalEnv } from "./env.ts";
import { idleChat } from "./service.ts";
import type {
  AgentInfo,
  ChatErrorKind,
  ChatPage,
  ChatPermission,
  ChatPermissionKind,
  ChatState,
  ChatTool,
  ChatToolStatus,
} from "./service.ts";
import { preamble, quoteMessage } from "./transcript.ts";

// The MCP server one chat's agent connects to.
export type ChatMcp = {
  url: string;
  token: string;
  // The history sessions opened on it so far.
  sessions(): string[];
  close(): Promise<void>;
};

// The workspace a chat's page is in, as far as a chat needs it.
export type ChatHost = {
  // Chats of one workspace share it (`closeWorkspace`).
  key: string;
  // The workspace's name, for the agent's instructions.
  workspace: string;
  // The page's Markdown as it is now.
  transcript(docId: string): Promise<string>;
  // Adds a block to the end of the page.
  append(docId: string, markdown: string): Promise<void>;
  mcp(docId: string): Promise<ChatMcp>;
  // Every change to a page of the workspace that an agent session made, as it lands.
  changes(listener: (change: WorkspaceChange) => void): () => void;
};

export type WorkspaceChange = {
  sessionId: string;
  docId: string;
  change: ChatPage["change"];
};

export type AgentManagerOptions = {
  client: { name: string; version: string };
  // An empty directory for the chat's agent to start in: the workspace is reached through MCP.
  cwd(docId: string): Promise<string>;
  agents?: readonly AgentDef[];
  env?: () => Promise<NodeJS.ProcessEnv>;
  // The API key stored for an agent, if any.
  key?: (agentId: string) => Promise<string | null>;
  // An agent with nothing to do is stopped after this long (15 min).
  idleMs?: number;
  // How long an agent may take to start: `npx` downloads it the first time (3 min).
  startTimeoutMs?: number;
};

export type AgentManager = {
  agents(): Promise<AgentInfo[]>;
  state(docId: string): ChatState;
  subscribe(docId: string, listener: (state: ChatState) => void): () => void;
  send(host: ChatHost, input: { docId: string; agentId: string; text: string }): Promise<void>;
  cancel(docId: string): void;
  permit(docId: string, requestId: string, optionId: string | null): void;
  // Stops the agents of a workspace that is closing and forgets its chats.
  closeWorkspace(key: string): Promise<void>;
  closeAll(): Promise<void>;
};

type Running = {
  agentId: string;
  child: ChildProcessWithoutNullStreams;
  conn: AcpConnection;
  sessionId: string;
  mcp: ChatMcp;
  // Stops listening to the workspace's changes.
  unfollow: () => void;
};

type Ask = { permission: ChatPermission; answer: (optionId: string | null) => void };

type Chat = {
  state: ChatState;
  // The workspace of its page, known from the first message on.
  host: ChatHost | null;
  listeners: Set<(state: ChatState) => void>;
  run: Running | null;
  // Appends to the page, in order.
  writes: Promise<void>;
  asks: Ask[];
  cancelled: boolean;
  emitTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

class ChatError extends Error {
  constructor(
    readonly kind: ChatErrorKind,
    message: string,
  ) {
    super(message);
  }
}

const STREAM_EVERY_MS = 40;
const TOOL_STATUSES: readonly ChatToolStatus[] = ["pending", "in_progress", "completed", "failed"];
const PERMISSION_KINDS: readonly ChatPermissionKind[] = [
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
];

// A field of a message that should be a string.
const str = (value: unknown) => (typeof value === "string" ? value : "");

const ended = (chat: Chat): ChatState["turn"] =>
  chat.state.turn ? { ...chat.state.turn, endedAt: Date.now() } : null;

// "mcp__lydie__create_doc" (Claude Code) and "lydie: create_doc" or "lydie.create_doc" (titles
// other agents give) are all `create_doc`.
export function toolName(call: Record<string, unknown>): string | null {
  const raw = str(call.name) || str(call.title);
  const match = /^(?:mcp__)?lydie(?:__|[:./]\s*)([a-z_]+)$/i.exec(raw.trim());
  if (match) return match[1]!.toLowerCase();
  return str(call.name) || null;
}

// The input fields worth showing beside a call, in this order.
const SUBJECT_FIELDS = ["title", "query", "name"];

export function toolSubject(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  for (const field of SUBJECT_FIELDS) {
    const value = (input as Record<string, unknown>)[field];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 200);
  }
  return null;
}

const busy = (chat: Chat) =>
  chat.state.status === "starting" ||
  chat.state.status === "working" ||
  chat.state.status === "waiting";

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ChatError("failed", message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createAgentManager(options: AgentManagerOptions): AgentManager {
  const defs = options.agents ?? BUILT_IN_AGENTS;
  const env = options.env ?? (() => terminalEnv());
  const keyOf = options.key ?? (async () => null);
  const idleMs = options.idleMs ?? 15 * 60_000;
  const startTimeoutMs = options.startTimeoutMs ?? 3 * 60_000;
  const chats = new Map<string, Chat>();
  let askCounter = 0;

  function chatFor(docId: string): Chat {
    let chat = chats.get(docId);
    if (!chat) {
      chat = {
        state: idleChat(docId),
        host: null,
        listeners: new Set(),
        run: null,
        writes: Promise.resolve(),
        asks: [],
        cancelled: false,
        emitTimer: null,
        idleTimer: null,
      };
      chats.set(docId, chat);
    }
    return chat;
  }

  function emit(chat: Chat) {
    if (chat.emitTimer) clearTimeout(chat.emitTimer);
    chat.emitTimer = null;
    for (const listener of [...chat.listeners]) listener(chat.state);
  }

  function update(chat: Chat, patch: Partial<ChatState>) {
    chat.state = { ...chat.state, ...patch };
    emit(chat);
  }

  // For text as it streams: listeners hear of it at most every `STREAM_EVERY_MS`.
  function updateSoon(chat: Chat, patch: Partial<ChatState>) {
    chat.state = { ...chat.state, ...patch };
    chat.emitTimer ??= setTimeout(() => emit(chat), STREAM_EVERY_MS);
  }

  // Moves the message the agent has written so far into the page.
  function flush(chat: Chat): Promise<void> {
    const text = chat.state.text.trim();
    if (!text) return chat.writes;
    update(chat, { text: "" });
    const { docId } = chat.state;
    const host = chat.host;
    chat.writes = chat.writes
      .then(() => host?.append(docId, text))
      .catch((error: unknown) => console.error("[agents] could not save a reply:", error));
    return chat.writes;
  }

  function noteSessions(chat: Chat) {
    if (!chat.run) return;
    const known = new Set(chat.state.sessionIds);
    const added = chat.run.mcp.sessions().filter((id) => !known.has(id));
    if (added.length > 0) update(chat, { sessionIds: [...chat.state.sessionIds, ...added] });
  }

  function answerAll(chat: Chat) {
    const asks = chat.asks;
    chat.asks = [];
    for (const ask of asks) ask.answer(null);
  }

  async function stop(chat: Chat) {
    if (chat.idleTimer) clearTimeout(chat.idleTimer);
    chat.idleTimer = null;
    const run = chat.run;
    if (!run) return;
    noteSessions(chat);
    chat.run = null;
    answerAll(chat);
    run.conn.close("The agent was stopped");
    // Agents leave when their stdin ends; the signal is for one that does not.
    run.child.stdin.end();
    run.child.kill();
    run.unfollow();
    await run.mcp.close().catch(() => {});
  }

  function applyUpdate(chat: Chat, update_: Record<string, unknown>) {
    const kind = update_.sessionUpdate;
    if (kind === "agent_message_chunk") {
      const content = update_.content as { type?: string; text?: string } | undefined;
      if (content?.type === "text" && content.text) {
        updateSoon(chat, { text: chat.state.text + content.text });
      }
      return;
    }
    if (kind !== "tool_call" && kind !== "tool_call_update") return;
    const id = str(update_.toolCallId);
    if (!id) return;
    const status = TOOL_STATUSES.find((s) => s === update_.status);
    const title = str(update_.title) || null;
    const name = toolName(update_);
    const subject = toolSubject(update_.rawInput);
    const tools = chat.state.tools;
    const at = tools.findIndex((t) => t.id === id);
    if (at < 0) {
      // What it wrote before reaching for a tool is a finished message.
      void flush(chat);
      const tool: ChatTool = {
        id,
        title: title ?? name ?? "Tool",
        status: status ?? "pending",
        name,
        subject,
      };
      update(chat, { tools: [...chat.state.tools, tool] });
    } else {
      const next = [...tools];
      const tool = tools[at]!;
      next[at] = {
        id,
        title: title ?? tool.title,
        status: status ?? tool.status,
        name: name ?? tool.name,
        subject: subject ?? tool.subject,
      };
      update(chat, { tools: next });
    }
    if (status === "completed" || status === "failed") noteSessions(chat);
  }

  // A page changed in the workspace: the chat's, when one of its agent's sessions did it.
  function notePage(chat: Chat, change: WorkspaceChange) {
    if (!chat.run || !busy(chat) || change.docId === chat.state.docId) return;
    if (!chat.run.mcp.sessions().includes(change.sessionId)) return;
    const pages = chat.state.pages;
    const known = pages.find((p) => p.id === change.docId);
    // A page it made stays "created" however often it then edits it.
    if (known && (known.change === change.change || known.change === "created")) return;
    update(chat, {
      pages: known
        ? pages.map((p) => (p === known ? { ...p, change: change.change } : p))
        : [...pages, { id: change.docId, change: change.change }],
    });
  }

  function ask(chat: Chat, params: Record<string, unknown>): Promise<unknown> {
    const call = (params.toolCall ?? {}) as { toolCallId?: unknown; title?: unknown };
    const known = chat.state.tools.find((t) => t.id === call.toolCallId);
    const options = (Array.isArray(params.options) ? params.options : [])
      .map((o: { optionId?: unknown; name?: unknown; kind?: unknown }) => ({
        id: str(o.optionId),
        name: str(o.name),
        kind: PERMISSION_KINDS.find((k) => k === o.kind) ?? "allow_once",
      }))
      .filter((o) => o.id && o.name);
    const permission: ChatPermission = {
      id: String(++askCounter),
      title: typeof call.title === "string" ? call.title : (known?.title ?? "Use a tool"),
      options,
    };
    return new Promise((resolve) => {
      chat.asks.push({
        permission,
        answer: (optionId) =>
          resolve({
            outcome:
              optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId },
          }),
      });
      if (chat.asks.length === 1) update(chat, { status: "waiting", permission });
    });
  }

  async function start(chat: Chat, host: ChatHost, def: AgentDef): Promise<Running> {
    const { docId } = chat.state;
    const [base, key, cwd] = await Promise.all([env(), keyOf(def.id), options.cwd(docId)]);
    const childEnv: NodeJS.ProcessEnv = { ...base, ...def.env };
    if (key && def.keyEnv) childEnv[def.keyEnv] = key;

    const child = spawn(def.command, [...def.args], {
      cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    const exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("error", () => resolve());
    });
    const lastWords = () => {
      const words = stderr.trim().split("\n").at(-1)?.trim();
      return words ? `${def.name} stopped: ${words}` : `${def.name} stopped unexpectedly`;
    };

    let run: Running | null = null;
    const conn = connectAcp(
      { input: child.stdin, output: child.stdout },
      {
        async request(method, params) {
          if (method === "session/request_permission") {
            return ask(chat, (params ?? {}) as Record<string, unknown>);
          }
          // No file or terminal access is offered (see `initialize`): the workspace is MCP's.
          throw methodNotFound(method);
        },
        notification(method, params) {
          if (method !== "session/update" || !run || chat.run !== run) return;
          const { sessionId, update: update_ } = (params ?? {}) as {
            sessionId?: string;
            update?: Record<string, unknown>;
          };
          if (sessionId === run.sessionId && update_) applyUpdate(chat, update_);
        },
        // Its output ends a moment before the process is reported gone.
        endReason: () =>
          Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1000))]).then(
            lastWords,
          ),
        closed() {
          // It went away by itself (a crash, or it was killed): the next message starts another.
          if (run && chat.run === run) void stop(chat);
        },
      },
    );
    void exited.then(() => conn.close(lastWords()));

    let mcp: ChatMcp | null = null;
    try {
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", () => resolve());
        child.once("error", (error: NodeJS.ErrnoException) => {
          conn.close(error.message);
          reject(
            error.code === "ENOENT"
              ? new ChatError(
                  "not-installed",
                  `"${def.command}" was not found on this computer. ` +
                    (def.command === "npx"
                      ? `${def.name} is started with npx: install Node.js (nodejs.org), then try again.`
                      : `Install ${def.name}, then try again.`),
                )
              : error,
          );
        });
      });
      const init = await withTimeout(
        conn.request<{
          protocolVersion?: number;
          agentCapabilities?: { mcpCapabilities?: { http?: boolean } };
        }>("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { ...options.client, title: "Lydie" },
        }),
        startTimeoutMs,
        `${def.name} did not start in time.`,
      );
      if (init.protocolVersion !== 1) {
        throw new ChatError(
          "failed",
          `${def.name} speaks a version of the agent protocol Lydie does not (${String(init.protocolVersion)}).`,
        );
      }
      if (!init.agentCapabilities?.mcpCapabilities?.http) {
        throw new ChatError(
          "failed",
          `${def.name} cannot connect to Lydie's tools: it does not take MCP servers over HTTP.`,
        );
      }
      mcp = await host.mcp(docId);
      const session = await conn.request<{ sessionId: string }>("session/new", {
        cwd,
        mcpServers: [
          {
            type: "http",
            name: "lydie",
            url: mcp.url,
            headers: [{ name: "Authorization", value: `Bearer ${mcp.token}` }],
          },
        ],
      });
      const unfollow = host.changes((change) => notePage(chat, change));
      run = { agentId: def.id, child, conn, sessionId: session.sessionId, mcp, unfollow };
      return run;
    } catch (error) {
      conn.close("The agent could not be started");
      child.stdin.end();
      child.kill();
      await mcp?.close().catch(() => {});
      throw error;
    }
  }

  function describe(error: unknown, def: AgentDef): ChatState["error"] {
    if (error instanceof ChatError) return { kind: error.kind, message: error.message };
    if (error instanceof AcpError && error.code === AUTH_REQUIRED) {
      return { kind: "auth", message: `${def.name} is not signed in. ${def.signIn}` };
    }
    return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
  }

  async function turn(chat: Chat, host: ChatHost, def: AgentDef, text: string, earlier: string) {
    try {
      let fresh = false;
      if (chat.run && chat.run.agentId !== def.id) await stop(chat);
      if (!chat.run) {
        const run = await start(chat, host, def);
        if (chat.cancelled) {
          chat.run = run;
          await stop(chat);
          update(chat, { status: "idle" });
          return;
        }
        chat.run = run;
        fresh = true;
      }
      const run = chat.run;
      update(chat, { status: "working" });
      const { docId } = chat.state;
      const intro = preamble({ workspace: host.workspace, docId, earlier });
      const result = await run.conn.request<{ stopReason?: string }>("session/prompt", {
        sessionId: run.sessionId,
        prompt: [...(fresh ? [{ type: "text", text: intro }] : []), { type: "text", text }],
      });
      await flush(chat);
      noteSessions(chat);
      const stopped =
        result.stopReason === "refusal"
          ? `${def.name} declined to continue.`
          : result.stopReason === "max_tokens" || result.stopReason === "max_turn_requests"
            ? `${def.name} stopped before it was finished: the turn got too long.`
            : null;
      update(chat, {
        status: stopped ? "error" : "idle",
        error: stopped ? { kind: "failed", message: stopped } : null,
        permission: null,
        turn: ended(chat),
      });
    } catch (error) {
      await flush(chat);
      answerAll(chat);
      // Stopped on purpose while it worked (`cancel` before it had started, a closing workspace).
      const quiet = chat.cancelled && !(error instanceof ChatError);
      update(chat, {
        status: quiet ? "idle" : "error",
        error: quiet ? null : describe(error, def),
        permission: null,
        turn: ended(chat),
      });
    } finally {
      if (chat.run) {
        chat.idleTimer = setTimeout(() => void stop(chat), idleMs);
        chat.idleTimer.unref?.();
      }
    }
  }

  return {
    async agents() {
      return Promise.all(
        defs.map(async (def) => ({
          id: def.id,
          name: def.name,
          keyName: def.keyEnv,
          hasKey: def.keyEnv ? Boolean(await keyOf(def.id).catch(() => null)) : false,
          signIn: def.signIn,
        })),
      );
    },

    state: (docId) => chats.get(docId)?.state ?? idleChat(docId),

    subscribe(docId, listener) {
      const chat = chatFor(docId);
      chat.listeners.add(listener);
      listener(chat.state);
      return () => chat.listeners.delete(listener);
    },

    async send(host, input) {
      const def = defs.find((d) => d.id === input.agentId);
      if (!def) throw new Error(`Unknown agent: ${input.agentId}`);
      const text = input.text.trim();
      if (!text) throw new Error("The message is empty");
      const chat = chatFor(input.docId);
      if (busy(chat)) throw new Error("The agent is still working on the last message");
      chat.host = host;
      chat.cancelled = false;
      if (chat.idleTimer) clearTimeout(chat.idleTimer);
      chat.idleTimer = null;
      update(chat, {
        agentId: def.id,
        status: chat.run?.agentId === def.id ? "working" : "starting",
        text: "",
        tools: [],
        pages: [],
        turn: { startedAt: Date.now(), endedAt: null },
        permission: null,
        error: null,
      });
      try {
        // Read before the message goes in: a new agent process gets what came before it.
        const earlier = chat.run?.agentId === def.id ? "" : await host.transcript(input.docId);
        await host.append(input.docId, quoteMessage(text));
        void turn(chat, host, def, text, earlier);
      } catch (error) {
        update(chat, { status: "idle", turn: null });
        throw error;
      }
    },

    cancel(docId) {
      const chat = chats.get(docId);
      if (!chat || !busy(chat)) return;
      chat.cancelled = true;
      // ACP: every open permission request is answered "cancelled" with the turn.
      answerAll(chat);
      chat.run?.conn.notify("session/cancel", { sessionId: chat.run.sessionId });
    },

    permit(docId, requestId, optionId) {
      const chat = chats.get(docId);
      const at = chat?.asks.findIndex((a) => a.permission.id === requestId) ?? -1;
      if (!chat || at < 0) return;
      const [asked] = chat.asks.splice(at, 1);
      const next = chat.asks[0]?.permission ?? null;
      update(chat, { status: next ? "waiting" : "working", permission: next });
      asked!.answer(optionId);
    },

    async closeWorkspace(key) {
      const closing = [...chats.values()].filter((chat) => chat.host?.key === key);
      for (const chat of closing) {
        chat.cancelled = true;
        chats.delete(chat.state.docId);
      }
      await Promise.all(closing.map((chat) => stop(chat)));
    },

    async closeAll() {
      const closing = [...chats.values()];
      chats.clear();
      for (const chat of closing) chat.cancelled = true;
      await Promise.all(closing.map((chat) => stop(chat)));
    },
  };
}
