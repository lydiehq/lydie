import type { ChildProcessWithoutNullStreams } from "node:child_process";
// Chats with agents. A chat starts its agent's process on the first message, gives it an MCP
// server for the workspace (so everything it changes is recorded under an agent session and can
// be undone), streams its turn as `ChatState`, and keeps what was said as the chat's messages.
// Nothing here knows Electron or the database: the host passes both in (`ChatHost`).
import { randomUUID } from "node:crypto";

import { AcpError, AUTH_REQUIRED, connectAcp, methodNotFound } from "./acp.ts";
import type { AcpConnection } from "./acp.ts";
import { BUILT_IN_AGENTS } from "./agents.ts";
import type { AgentDef } from "./agents.ts";
import { killTree, resolveCommand, spawnCommand } from "./command.ts";
import { terminalEnv } from "./env.ts";
import { idleChat } from "./service.ts";
import type {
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
} from "./service.ts";
import type { ChatRecord, ChatStore } from "./store.ts";
import { chatTitle, mentionsNote, NEW_CHAT_TITLE, preamble } from "./transcript.ts";

// The MCP server one chat's agent connects to.
export type ChatMcp = {
  url: string;
  token: string;
  // The history sessions opened on it so far.
  sessions(): string[];
  close(): Promise<void>;
};

// The workspace a chat belongs to, as far as chats need it.
export type ChatHost = {
  // Chats of one workspace share it (`closeWorkspace`).
  key: string;
  // The workspace's name, for the agent's instructions.
  workspace: string;
  // Where this workspace's chats are kept.
  store: ChatStore;
  mcp(chatId: string): Promise<ChatMcp>;
  // Every change to a page of the workspace that an agent session made, as it lands.
  changes(listener: (change: WorkspaceChange) => void): () => void;
};

export type WorkspaceChange = {
  sessionId: string;
  docId: string;
  change: ChatPage["change"];
  // The collection the page was added to, when it is one of its pages: the chat counts it
  // there instead of listing every page of a collection being filled.
  rowOf?: string | null;
};

export type AgentManagerOptions = {
  client: { name: string; version: string };
  // An empty directory for the chat's agent to start in: the workspace is reached through MCP.
  cwd(chatId: string): Promise<string>;
  agents?: readonly AgentDef[];
  env?: () => Promise<NodeJS.ProcessEnv>;
  // What agents last said they let a chat choose, kept between runs of the app, so a chat's
  // model can be picked before its agent has started.
  optionsCache?: {
    read(): Promise<Record<string, ChatOption[]>>;
    write(all: Record<string, ChatOption[]>): Promise<void>;
  };
  // An agent with nothing to do is stopped after this long (15 min).
  idleMs?: number;
  // How long an agent may take to start: `npx` downloads it the first time (3 min).
  startTimeoutMs?: number;
};

export type AgentManager = {
  agents(): Promise<AgentInfo[]>;
  // The ids of the agents whose command is on this device's PATH. Nothing else is looked at: not
  // their files, not whether they are signed in.
  installed(): Promise<string[]>;
  // The workspace's chats, the most recently used first.
  chats(host: ChatHost): Promise<ChatSummary[]>;
  subscribeChats(host: ChatHost, listener: (chats: ChatSummary[]) => void): () => void;
  create(
    host: ChatHost,
    input: { agentId: string; options?: Record<string, string> },
  ): Promise<ChatSummary>;
  // Chooses one of its agent's options for a chat (its model); a running agent is told at once.
  setOption(host: ChatHost, chatId: string, optionId: string, value: string): Promise<void>;
  rename(host: ChatHost, chatId: string, title: string): Promise<void>;
  // Stops its agent and deletes what was said.
  remove(host: ChatHost, chatId: string): Promise<void>;
  messages(host: ChatHost, chatId: string): Promise<ChatMessage[]>;
  subscribeMessages(
    host: ChatHost,
    chatId: string,
    listener: (messages: ChatMessage[]) => void,
  ): () => void;
  state(chatId: string): ChatState;
  subscribe(chatId: string, listener: (state: ChatState) => void): () => void;
  send(
    host: ChatHost,
    input: { chatId: string; agentId: string; text: string; mentions?: ChatMention[] },
  ): Promise<void>;
  cancel(chatId: string): void;
  permit(chatId: string, requestId: string, optionId: string | null): void;
  // Stops the agents of a workspace that is closing and forgets its chats (they stay stored).
  closeWorkspace(key: string): Promise<void>;
  closeAll(): Promise<void>;
};

// A workspace's chats, read from its store once.
type Workspace = {
  key: string;
  store: ChatStore;
  records: Map<string, ChatRecord>;
  loaded: Promise<void>;
  listeners: Set<(chats: ChatSummary[]) => void>;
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

// One turn, from `send` until it ends. The work it starts holds on to it and checks `cancelled`
// after every wait.
type Turn = { cancelled: boolean };

// `ChatState.status` is this phase's projection (an ended turn is "idle" or "error").
type Phase =
  | { kind: "idle" }
  | { kind: "starting" | "working" | "waiting"; turn: Turn }
  // Removed, or its workspace closed: nothing starts here again.
  | { kind: "closed" };

type ChatEvent =
  | { type: "send"; turn: Turn; starting: boolean; patch: Partial<ChatState> }
  | { type: "started"; turn: Turn }
  | { type: "asked" }
  | { type: "answered" }
  | { type: "cancel" }
  | { type: "ended"; turn: Turn; error: ChatState["error"] }
  | { type: "close" };

type Chat = {
  state: ChatState;
  phase: Phase;
  // Its workspace, known from the first message on.
  host: ChatHost | null;
  listeners: Set<(state: ChatState) => void>;
  messageListeners: Set<(messages: ChatMessage[]) => void>;
  run: Running | null;
  asks: Ask[];
  // The pages this turn added to collections.
  rows: Set<string>;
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

// The plan or account an agent says it is signed in with (`auth/status_update`), by its label
// only: the address it is signed in as stays in the agent.
export function accountLabel(params: unknown): string | null {
  const accounts = (params as { accounts?: unknown } | null)?.accounts;
  if (!Array.isArray(accounts)) return null;
  const list = accounts as { label?: unknown; active?: unknown }[];
  const active = list.find((a) => a?.active) ?? list[0];
  return str(active?.label) || null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// The page a call reads or changes, when its input names one.
export function toolDocId(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const fields = input as Record<string, unknown>;
  // A page by `id`, a collection by `databaseId`, the page a note is left on by `documentId`.
  for (const field of ["id", "databaseId", "documentId"]) {
    const id = fields[field];
    if (typeof id === "string" && UUID.test(id)) return id;
  }
  return null;
}

// An agent's `configOptions` (ACP), as far as a chat offers them: the ones with a list to pick
// from. Groups of choices are flattened.
export function chatOptions(value: unknown): ChatOption[] {
  if (!Array.isArray(value)) return [];
  const found: ChatOption[] = [];
  for (const raw of value as Record<string, unknown>[]) {
    if (!raw || raw.type !== "select" || !Array.isArray(raw.options)) continue;
    const choices = (raw.options as Record<string, unknown>[])
      .flatMap((o) => (Array.isArray(o?.options) ? (o.options as Record<string, unknown>[]) : [o]))
      .map((o) => ({
        value: str(o?.value),
        name: str(o?.name) || str(o?.value),
        description: str(o?.description) || null,
      }))
      .filter((o) => o.value);
    const id = str(raw.id);
    if (!id || choices.length < 2) continue;
    found.push({
      id,
      name: str(raw.name) || id,
      category: str(raw.category) || null,
      value: str(raw.currentValue) || choices[0]!.value,
      choices,
    });
  }
  return found;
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
  chat.phase.kind === "starting" || chat.phase.kind === "working" || chat.phase.kind === "waiting";

const CANCELLED = { outcome: { outcome: "cancelled" } };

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

function notInstalled(def: AgentDef) {
  return new ChatError(
    "not-installed",
    `"${def.command}" was not found on this computer. ` +
      (def.command === "npx"
        ? `${def.name} is started with npx: install Node.js (nodejs.org), then try again.`
        : `Install ${def.name}, then try again.`),
  );
}

export function createAgentManager(options: AgentManagerOptions): AgentManager {
  const defs = options.agents ?? BUILT_IN_AGENTS;
  const env = options.env ?? (() => terminalEnv());
  const idleMs = options.idleMs ?? 15 * 60_000;
  const startTimeoutMs = options.startTimeoutMs ?? 3 * 60_000;
  const chats = new Map<string, Chat>();
  let askCounter = 0;

  const workspaces = new Map<string, Workspace>();

  // The account each agent said it runs on, since the app started.
  const accounts = new Map<string, string>();

  // What each agent offers, as it last said; read from the cache once.
  const offered = new Map<string, ChatOption[]>();
  const offeredLoaded = (options.optionsCache?.read() ?? Promise.resolve({})).then(
    (all: Record<string, ChatOption[]>) => {
      for (const [agentId, list] of Object.entries(all)) {
        if (!offered.has(agentId)) offered.set(agentId, list);
      }
    },
    () => {},
  );

  function offers(agentId: string, list: ChatOption[]) {
    if (JSON.stringify(offered.get(agentId)) === JSON.stringify(list)) return;
    offered.set(agentId, list);
    void options.optionsCache
      ?.write(Object.fromEntries(offered))
      .catch((error: unknown) => console.error("[agents] could not keep the options:", error));
  }

  // Tells a running agent what a chat chose, where that differs from what the agent has.
  async function choose(run: Running, current: ChatOption[], chosen: Record<string, string>) {
    for (const option of current) {
      const value = chosen[option.id];
      if (value === undefined || value === option.value) continue;
      if (!option.choices.some((choice) => choice.value === value)) continue;
      await run.conn.request("session/set_config_option", {
        sessionId: run.sessionId,
        configId: option.id,
        value,
      });
    }
  }

  function workspaceOf(host: ChatHost): Workspace {
    let workspace = workspaces.get(host.key);
    if (!workspace) {
      const records = new Map<string, ChatRecord>();
      workspace = {
        key: host.key,
        store: host.store,
        records,
        loaded: host.store.list().then(
          (list) => {
            for (const record of list) if (!records.has(record.id)) records.set(record.id, record);
          },
          (error: unknown) => console.error("[agents] could not read the chats:", error),
        ),
        listeners: new Set(),
      };
      workspaces.set(host.key, workspace);
    }
    return workspace;
  }

  const summaries = (workspace: Workspace): ChatSummary[] =>
    [...workspace.records.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(summaryOf);

  function summaryOf({ id, title, agentId, updatedAt, options }: ChatRecord): ChatSummary {
    return { id, title, agentId, updatedAt, options: { ...options } };
  }

  function listChanged(workspace: Workspace) {
    const list = summaries(workspace);
    for (const listener of [...workspace.listeners]) listener(list);
  }

  // A chat of the workspace, once its chats are read.
  async function recordOf(host: ChatHost, chatId: string): Promise<ChatRecord> {
    const workspace = workspaceOf(host);
    await workspace.loaded;
    const record = workspace.records.get(chatId);
    if (!record) throw new Error("This chat no longer exists");
    return record;
  }

  function save(workspace: Workspace, record: ChatRecord): Promise<void> {
    return workspace.store
      .write(record)
      .catch((error: unknown) => console.error("[agents] could not save a chat:", error));
  }

  // Adds what was said to the chat and tells whoever shows it.
  function say(
    chat: Chat,
    role: ChatMessage["role"],
    text: string,
    mentions: readonly ChatMention[] = [],
  ): Promise<void> {
    const workspace = chat.host && workspaces.get(chat.host.key);
    const record = workspace?.records.get(chat.state.chatId);
    if (!workspace || !record) return Promise.resolve();
    const at = Date.now();
    record.messages = [
      ...record.messages,
      { id: randomUUID(), role, text, at, ...(mentions.length ? { mentions: [...mentions] } : {}) },
    ];
    record.updatedAt = at;
    for (const listener of [...chat.messageListeners]) listener(record.messages);
    listChanged(workspace);
    return save(workspace, record);
  }

  function chatFor(chatId: string): Chat {
    let chat = chats.get(chatId);
    if (!chat) {
      chat = {
        state: idleChat(chatId),
        phase: { kind: "idle" },
        host: null,
        listeners: new Set(),
        messageListeners: new Set(),
        run: null,
        asks: [],
        rows: new Set(),
        emitTimer: null,
        idleTimer: null,
      };
      chats.set(chatId, chat);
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

  // Every change of phase goes through here; an event the phase does not take is refused (false).
  function move(chat: Chat, event: ChatEvent): boolean {
    const phase = chat.phase;
    switch (event.type) {
      case "send":
        if (phase.kind !== "idle") return false;
        chat.phase = { kind: event.starting ? "starting" : "working", turn: event.turn };
        update(chat, { ...event.patch, status: chat.phase.kind });
        return true;
      case "started":
        if (phase.kind !== "starting" || phase.turn !== event.turn || phase.turn.cancelled) {
          return false;
        }
        chat.phase = { kind: "working", turn: phase.turn };
        update(chat, { status: "working" });
        return true;
      case "asked": {
        const permission = chat.asks[0]?.permission;
        if (phase.kind !== "working" || phase.turn.cancelled || !permission) return false;
        chat.phase = { kind: "waiting", turn: phase.turn };
        update(chat, { status: "waiting", permission });
        return true;
      }
      case "answered": {
        if (phase.kind !== "waiting") return false;
        const next = chat.asks[0]?.permission ?? null;
        chat.phase = { kind: next ? "waiting" : "working", turn: phase.turn };
        update(chat, { status: chat.phase.kind, permission: next });
        return true;
      }
      case "cancel":
        if (!("turn" in phase) || phase.turn.cancelled) return false;
        phase.turn.cancelled = true;
        if (phase.kind === "waiting") {
          chat.phase = { kind: "working", turn: phase.turn };
          update(chat, { status: "working", permission: null });
        }
        return true;
      case "ended":
        if (!("turn" in phase) || phase.turn !== event.turn) return false;
        chat.phase = { kind: "idle" };
        update(chat, {
          status: event.error ? "error" : "idle",
          error: event.error,
          permission: null,
          turn: ended(chat),
        });
        return true;
      case "close":
        if (phase.kind === "closed") return false;
        if ("turn" in phase) phase.turn.cancelled = true;
        chat.phase = { kind: "closed" };
        return true;
    }
  }

  // For text as it streams: listeners hear of it at most every `STREAM_EVERY_MS`.
  function updateSoon(chat: Chat, patch: Partial<ChatState>) {
    chat.state = { ...chat.state, ...patch };
    chat.emitTimer ??= setTimeout(() => emit(chat), STREAM_EVERY_MS);
  }

  // The message the agent has written so far is finished: it joins the chat's messages.
  function flush(chat: Chat): Promise<void> {
    const text = chat.state.text.trim();
    if (!text) return Promise.resolve();
    // First the message, then the empty text: whoever shows both never shows neither.
    const saved = say(chat, "agent", text);
    update(chat, { text: "" });
    return saved;
  }

  // The turn is over: its steps are kept with the chat, on the message that ends it (one
  // without text when it ended on a step). A step that never finished did not happen.
  function keepWork(chat: Chat): Promise<void> {
    const { tools, turn, chatId } = chat.state;
    const workspace = chat.host && workspaces.get(chat.host.key);
    const record = workspace?.records.get(chatId);
    if (!workspace || !record || !turn || tools.length === 0) return Promise.resolve();
    const work: ChatWork = {
      tools: tools.map((tool) =>
        tool.status === "completed" || tool.status === "failed"
          ? tool
          : { ...tool, status: "failed" },
      ),
      startedAt: turn.startedAt,
      endedAt: Date.now(),
    };
    const last = record.messages.at(-1);
    record.messages =
      last && last.role === "agent" && last.at >= turn.startedAt && !last.work
        ? [...record.messages.slice(0, -1), { ...last, work }]
        : [...record.messages, { id: randomUUID(), role: "agent", text: "", at: Date.now(), work }];
    for (const listener of [...chat.messageListeners]) listener(record.messages);
    return save(workspace, record);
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
    if (chat.emitTimer) clearTimeout(chat.emitTimer);
    chat.emitTimer = null;
    const run = chat.run;
    if (!run) return;
    noteSessions(chat);
    chat.run = null;
    answerAll(chat);
    run.conn.close("The agent was stopped");
    // Agents leave when their stdin ends; the signal is for one that does not.
    run.child.stdin.end();
    killTree(run.child);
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
    if (kind === "usage_update") {
      const used = Number(update_.used);
      const size = Number(update_.size);
      if (Number.isFinite(used) && size > 0) update(chat, { usage: { used, size } });
      return;
    }
    if (kind !== "tool_call" && kind !== "tool_call_update") return;
    const id = str(update_.toolCallId);
    if (!id) return;
    const status = TOOL_STATUSES.find((s) => s === update_.status);
    const title = str(update_.title) || null;
    const name = toolName(update_);
    const subject = toolSubject(update_.rawInput);
    const docId = toolDocId(update_.rawInput);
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
        docId,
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
        docId: docId ?? tool.docId,
      };
      update(chat, { tools: next });
    }
    if (status === "completed" || status === "failed") noteSessions(chat);
  }

  // A page changed in the workspace: the chat's, when one of its agent's sessions did it.
  function notePage(chat: Chat, change: WorkspaceChange) {
    if (!chat.run || !busy(chat)) return;
    if (!chat.run.mcp.sessions().includes(change.sessionId)) return;
    const pages = chat.state.pages;
    // What it then does to a page it added to a collection is part of adding it.
    if (chat.rows.has(change.docId)) return;
    // A page added to a collection counts on the collection.
    if (change.change === "created" && change.rowOf) {
      chat.rows.add(change.docId);
      const collection = pages.find((p) => p.id === change.rowOf);
      update(chat, {
        pages: collection
          ? pages.map((p) => (p === collection ? { ...p, rows: (p.rows ?? 0) + 1 } : p))
          : [...pages, { id: change.rowOf, change: "edited", rows: 1 }],
      });
      return;
    }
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
    const phase = chat.phase;
    // Asked after the turn was cancelled or had ended: ACP's answer to that is "cancelled".
    if ((phase.kind !== "working" && phase.kind !== "waiting") || phase.turn.cancelled) {
      return Promise.resolve(CANCELLED);
    }
    return new Promise((resolve) => {
      chat.asks.push({
        permission,
        answer: (optionId) =>
          resolve(optionId === null ? CANCELLED : { outcome: { outcome: "selected", optionId } }),
      });
      move(chat, { type: "asked" });
    });
  }

  async function start(chat: Chat, host: ChatHost, def: AgentDef): Promise<Running> {
    const { chatId } = chat.state;
    const [base, cwd] = await Promise.all([env(), options.cwd(chatId)]);
    const childEnv: NodeJS.ProcessEnv = { ...base, ...def.env };

    const child = spawnCommand(def.command, def.args, { cwd, env: childEnv });
    if (!child) throw notInstalled(def);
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
            if (!run || chat.run !== run) return CANCELLED;
            return ask(chat, (params ?? {}) as Record<string, unknown>);
          }
          // No file or terminal access is offered (see `initialize`): the workspace is MCP's.
          throw methodNotFound(method);
        },
        notification(method, params) {
          if (method === "auth/status_update") {
            const label = accountLabel(params);
            if (label) accounts.set(def.id, label);
            return;
          }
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
          reject(error.code === "ENOENT" ? notInstalled(def) : error);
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
      mcp = await host.mcp(chatId);
      const session = await conn.request<{
        sessionId: string;
        configOptions?: unknown;
      }>("session/new", {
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
      // What it offers is its defaults: kept as that, before the chat's own choices are made.
      const current = chatOptions(session.configOptions);
      offers(def.id, current);
      const chosen = workspaces.get(host.key)?.records.get(chatId)?.options ?? {};
      await choose(run, current, chosen).catch((error: unknown) =>
        console.error("[agents] could not set an option:", error),
      );
      return run;
    } catch (error) {
      conn.close("The agent could not be started");
      child.stdin.end();
      killTree(child);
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

  async function turn(
    chat: Chat,
    current: Turn,
    host: ChatHost,
    def: AgentDef,
    text: string,
    earlier: readonly ChatMessage[],
    mentions: readonly ChatMention[],
  ) {
    let error: ChatState["error"] = null;
    try {
      if (chat.run && chat.run.agentId !== def.id) await stop(chat);
      let fresh = false;
      if (!chat.run && !current.cancelled) {
        const started = await start(chat, host, def);
        chat.run = started;
        if (current.cancelled) await stop(chat);
        else fresh = true;
      }
      const run = chat.run;
      // Cancelled (or its workspace closed) before the prompt went out: it never does.
      if (current.cancelled || !run) return;
      move(chat, { type: "started", turn: current });
      const intro = preamble({ workspace: host.workspace, earlier });
      const result = await run.conn.request<{ stopReason?: string }>("session/prompt", {
        sessionId: run.sessionId,
        prompt: [
          ...(fresh ? [{ type: "text", text: intro }] : []),
          { type: "text", text: text + mentionsNote(mentions) },
        ],
      });
      const stopped =
        result.stopReason === "refusal"
          ? `${def.name} declined to continue.`
          : result.stopReason === "max_tokens" || result.stopReason === "max_turn_requests"
            ? `${def.name} stopped before it was finished: the turn got too long.`
            : null;
      if (stopped) error = { kind: "failed", message: stopped };
    } catch (failure) {
      // Stopped on purpose while it worked (cancelled, a closing workspace) is no error.
      const quiet = current.cancelled && !(failure instanceof ChatError);
      if (!quiet) error = describe(failure, def);
    } finally {
      await flush(chat);
      await keepWork(chat);
      answerAll(chat);
      noteSessions(chat);
      move(chat, { type: "ended", turn: current, error });
      if (chat.run && chat.phase.kind !== "closed") {
        chat.idleTimer = setTimeout(() => void stop(chat), idleMs);
        chat.idleTimer.unref?.();
      }
    }
  }

  return {
    async agents() {
      await offeredLoaded;
      return Promise.all(
        defs.map(async (def) => ({
          id: def.id,
          name: def.name,
          signIn: def.signIn,
          options: offered.get(def.id) ?? [],
          account: accounts.get(def.id) ?? null,
        })),
      );
    },

    async installed() {
      const path = await env();
      return defs
        .filter((def) => resolveCommand(def.detect ?? def.command, { env: path }) !== null)
        .map((def) => def.id);
    },

    async chats(host) {
      const workspace = workspaceOf(host);
      await workspace.loaded;
      return summaries(workspace);
    },

    subscribeChats(host, listener) {
      const workspace = workspaceOf(host);
      let on = true;
      void workspace.loaded.then(() => {
        if (!on) return;
        workspace.listeners.add(listener);
        listener(summaries(workspace));
      });
      return () => {
        on = false;
        workspace.listeners.delete(listener);
      };
    },

    async create(host, input) {
      if (!defs.some((d) => d.id === input.agentId)) {
        throw new Error(`Unknown agent: ${input.agentId}`);
      }
      const workspace = workspaceOf(host);
      await workspace.loaded;
      const now = Date.now();
      const record: ChatRecord = {
        id: randomUUID(),
        title: NEW_CHAT_TITLE,
        agentId: input.agentId,
        createdAt: now,
        updatedAt: now,
        options: { ...input.options },
        messages: [],
      };
      workspace.records.set(record.id, record);
      await workspace.store.write(record);
      listChanged(workspace);
      return summaryOf(record);
    },

    async setOption(host, chatId, optionId, value) {
      const record = await recordOf(host, chatId);
      const workspace = workspaceOf(host);
      record.options = { ...record.options, [optionId]: value };
      listChanged(workspace);
      await save(workspace, record);
      const run = chats.get(chatId)?.run;
      if (!run) return;
      await run.conn.request("session/set_config_option", {
        sessionId: run.sessionId,
        configId: optionId,
        value,
      });
    },

    async rename(host, chatId, title) {
      const record = await recordOf(host, chatId);
      const workspace = workspaceOf(host);
      record.title = title.trim().slice(0, 200) || NEW_CHAT_TITLE;
      listChanged(workspace);
      await save(workspace, record);
    },

    async remove(host, chatId) {
      const workspace = workspaceOf(host);
      await workspace.loaded;
      const chat = chats.get(chatId);
      if (chat) {
        move(chat, { type: "close" });
        chats.delete(chatId);
        await stop(chat);
      }
      if (!workspace.records.delete(chatId)) return;
      listChanged(workspace);
      await workspace.store.remove(chatId);
    },

    messages: async (host, chatId) => (await recordOf(host, chatId)).messages,

    subscribeMessages(host, chatId, listener) {
      const chat = chatFor(chatId);
      let on = true;
      void recordOf(host, chatId).then(
        (record) => {
          if (!on) return;
          chat.messageListeners.add(listener);
          listener(record.messages);
        },
        () => on && listener([]),
      );
      return () => {
        on = false;
        chat.messageListeners.delete(listener);
      };
    },

    state: (chatId) => chats.get(chatId)?.state ?? idleChat(chatId),

    subscribe(chatId, listener) {
      const chat = chatFor(chatId);
      chat.listeners.add(listener);
      listener(chat.state);
      return () => chat.listeners.delete(listener);
    },

    async send(host, input) {
      const def = defs.find((d) => d.id === input.agentId);
      if (!def) throw new Error(`Unknown agent: ${input.agentId}`);
      const text = input.text.trim();
      if (!text) throw new Error("The message is empty");
      const record = await recordOf(host, input.chatId);
      const chat = chatFor(input.chatId);
      if (busy(chat)) throw new Error("The agent is still working on the last message");
      chat.host = host;
      chat.rows.clear();
      if (chat.idleTimer) clearTimeout(chat.idleTimer);
      chat.idleTimer = null;
      // A new agent process is told what was said before it started.
      const earlier = chat.run?.agentId === def.id ? [] : record.messages;
      // The first message names the chat.
      if (record.messages.length === 0 && record.title === NEW_CHAT_TITLE) {
        record.title = chatTitle(text);
      }
      record.agentId = def.id;
      const current: Turn = { cancelled: false };
      const same = chat.run?.agentId === def.id;
      move(chat, {
        type: "send",
        turn: current,
        starting: !same,
        patch: {
          agentId: def.id,
          text: "",
          tools: [],
          pages: [],
          // What it reported of its context stays while the same process carries on.
          usage: same ? chat.state.usage : null,
          turn: { startedAt: Date.now(), endedAt: null },
          permission: null,
          error: null,
        },
      });
      const mentions = input.mentions ?? [];
      await say(chat, "user", text, mentions);
      void turn(chat, current, host, def, text, earlier, mentions);
    },

    cancel(chatId) {
      const chat = chats.get(chatId);
      if (!chat) return;
      // ACP: every open permission request is answered "cancelled" with the turn.
      answerAll(chat);
      if (!move(chat, { type: "cancel" })) return;
      chat.run?.conn.notify("session/cancel", { sessionId: chat.run.sessionId });
    },

    permit(chatId, requestId, optionId) {
      const chat = chats.get(chatId);
      const at = chat?.asks.findIndex((a) => a.permission.id === requestId) ?? -1;
      if (!chat || at < 0) return;
      const [asked] = chat.asks.splice(at, 1);
      move(chat, { type: "answered" });
      asked!.answer(optionId);
    },

    async closeWorkspace(key) {
      const closing = [...chats.values()].filter((chat) => chat.host?.key === key);
      for (const chat of closing) {
        move(chat, { type: "close" });
        chats.delete(chat.state.chatId);
      }
      workspaces.delete(key);
      await Promise.all(closing.map((chat) => stop(chat)));
    },

    async closeAll() {
      const closing = [...chats.values()];
      chats.clear();
      workspaces.clear();
      for (const chat of closing) move(chat, { type: "close" });
      await Promise.all(closing.map((chat) => stop(chat)));
    },
  };
}
