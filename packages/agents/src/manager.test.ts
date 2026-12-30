import { afterEach, describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentDef } from "./agents.ts";
import { chatOptions, createAgentManager, toolDocId, toolName, toolSubject } from "./manager.ts";
import type { AgentManager, ChatHost, WorkspaceChange } from "./manager.ts";
import type { ChatState } from "./service.ts";
import type { ChatRecord } from "./store.ts";

const FAKE = join(import.meta.dir, "../test/fake-agent.ts");

function agent(env: Record<string, string> = {}, id = "fake"): AgentDef {
  return {
    id,
    name: "Fake",
    command: process.execPath,
    args: [FAKE],
    env,
    signIn: "Run `fake login`.",
  };
}

function host() {
  const stored = new Map<string, ChatRecord>();
  let mcpClosed = 0;
  let mcpOpened = 0;
  // The next write waits for this, when set.
  let gate: Promise<void> | null = null;
  const followers = new Set<(change: WorkspaceChange) => void>();
  const value: ChatHost = {
    key: "workspace",
    workspace: "Notes",
    store: {
      list: async () => [...stored.values()].map((r) => structuredClone(r)),
      write: async (record) => {
        const waiting = gate;
        gate = null;
        const copy = structuredClone(record);
        await waiting;
        stored.set(record.id, copy);
      },
      remove: async (id) => void stored.delete(id),
    },
    changes(listener) {
      followers.add(listener);
      return () => followers.delete(listener);
    },
    mcp: async () => (
      mcpOpened++,
      {
        url: "http://127.0.0.1:1/mcp",
        token: "secret",
        sessions: () => ["session-1"],
        close: async () => void mcpClosed++,
      }
    ),
  };
  return {
    value,
    stored,
    // What was said in a stored chat, as "role: text".
    said: (id: string) => (stored.get(id)?.messages ?? []).map((m) => `${m.role}: ${m.text}`),
    closed: () => mcpClosed,
    opened: () => mcpOpened,
    // Holds the next write until the returned function is called.
    hold: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => (release = resolve));
      return release;
    },
    // A change to a page of the workspace, as the vault reports it.
    changed: (change: WorkspaceChange) => {
      for (const follower of [...followers]) follower(change);
    },
    followers: () => followers.size,
  };
}

let manager: AgentManager | null = null;
afterEach(async () => {
  await manager?.closeAll();
  manager = null;
});

function make(agents: AgentDef[]) {
  manager = createAgentManager({
    client: { name: "lydie-test", version: "0" },
    cwd: async () => tmpdir(),
    env: async () => ({ ...process.env }),
    agents,
  });
  return manager;
}

// Resolves with the first state that matches, from now on.
function until(m: AgentManager, docId: string, match: (state: ChatState) => boolean) {
  return new Promise<ChatState>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`timed out; last state: ${JSON.stringify(m.state(docId))}`));
    }, 15_000);
    const off = m.subscribe(docId, (state) => {
      if (!match(state)) return;
      clearTimeout(timer);
      queueMicrotask(() => off());
      resolve(state);
    });
  });
}

const settled = (state: ChatState) => state.status === "idle" || state.status === "error";

describe("a chat", () => {
  it("keeps what was said as the chat's messages", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hello\nthere" });
    expect(h.said(d1)).toEqual(["user: hello\nthere"]);
    const state = await until(m, d1, settled);
    expect(state.error).toBeNull();
    // The first message of a process comes with the instructions block.
    expect(h.said(d1)[1]).toBe("agent: blocks:2 said:hello\nthere");
    expect(state.sessionIds).toEqual(["session-1"]);
    expect(state.text).toBe("");

    await m.send(h.value, { chatId: d1, agentId: "fake", text: "again" });
    await until(m, d1, settled);
    expect(h.said(d1)[3]).toBe("agent: blocks:1 said:again");
  });

  it("streams the reply before it is saved", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    const streamed = until(m, d1, (s) => s.text === "one ");
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "slow" });
    expect((await streamed).status).toBe("working");
    await until(m, d1, settled);
    expect(h.said(d1).at(-1)).toBe("agent: one two");
  });

  it("saves what was written before a tool call as its own block", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    const tools: string[] = [];
    m.subscribe(d1, (s) => {
      for (const t of s.tools) tools.push(`${t.title}:${t.status}`);
    });
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "tool" });
    const state = await until(m, d1, settled);
    expect(h.said(d1)).toEqual(["user: tool", "agent: Looking.", "agent: Found it."]);
    expect(tools).toContain("Search pages:pending");
    expect(tools).toContain("Search pages:completed");
    // The turn's work stays to look at until the next message.
    expect(state.tools.map((t) => t.status)).toEqual(["completed"]);
    expect(state.turn!.endedAt).toBeGreaterThanOrEqual(state.turn!.startedAt);
    // And it is kept with the chat, on the message that ends the turn.
    const kept = (await m.messages(h.value, d1)).map((message) => message.work?.tools.length ?? 0);
    expect(kept).toEqual([0, 0, 1]);
  });

  it("names the page a call is writing before it exists, then reports the page", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "write Trip to Lisbon" });
    const writing = await until(m, d1, (s) => s.tools[0]?.subject === "Trip to Lisbon");
    expect(writing.tools[0]).toMatchObject({ name: "create_doc", status: "pending" });
    expect(writing.pages).toEqual([]);

    // Other sessions' changes are not this chat's.
    h.changed({ sessionId: "someone-else", docId: "p0", change: "created" });
    h.changed({ sessionId: "session-1", docId: "p1", change: "created" });
    h.changed({ sessionId: "session-1", docId: "p1", change: "edited" });
    h.changed({ sessionId: "session-1", docId: "p2", change: "edited" });
    const state = await until(m, d1, settled);
    expect(state.pages).toEqual([
      { id: "p1", change: "created" },
      { id: "p2", change: "edited" },
    ]);
    // Changes after the turn are not counted, and a stopped agent no longer listens.
    h.changed({ sessionId: "session-1", docId: "p3", change: "created" });
    expect(m.state(d1).pages).toHaveLength(2);
    await m.closeAll();
    expect(h.followers()).toBe(0);
  });

  it("counts pages added to a collection on the collection", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "write Reading list" });
    await until(m, d1, (s) => s.tools.length > 0);
    for (const row of ["r1", "r2", "r3"]) {
      h.changed({ sessionId: "session-1", docId: row, change: "created", rowOf: "books" });
    }
    // Filling in a row it just added is part of adding it, not an edit of a page.
    h.changed({ sessionId: "session-1", docId: "r2", change: "edited" });
    const state = await until(m, d1, settled);
    expect(state.pages).toEqual([{ id: "books", change: "edited", rows: 3 }]);
  });

  it("gives the agent the ids of the pages a message points at, and says how full it is", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    const mentions = [
      { id: "p1", title: "Meeting notes" },
      { id: "p2", title: "Plan", heading: "Budget" },
    ];
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "echo @Meeting notes", mentions });
    const state = await until(m, d1, settled);
    // What the person wrote is kept as written; the ids go to the agent only.
    expect(h.stored.get(d1)!.messages[0]).toMatchObject({ text: "echo @Meeting notes", mentions });
    expect(h.said(d1).at(-1)).toBe(
      'agent: echo @Meeting notes |  | The pages mentioned above with @: | - "Meeting notes" (page id p1) | - "Plan" (page id p2), the section "Budget"',
    );
    expect(state.usage).toEqual({ used: 2500, size: 10000 });
    // The plan it runs on, never the address.
    expect((await m.agents())[0]!.account).toBe("Fake Plus");
  });

  it("asks before the agent does something, and passes the answer on", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "ask" });
    const waiting = await until(m, d1, (s) => s.status === "waiting");
    expect(waiting.permission?.title).toBe("Create a page");
    expect(waiting.permission?.options.map((o) => o.kind)).toEqual(["allow_once", "reject_once"]);
    m.permit(d1, waiting.permission!.id, "yes");
    await until(m, d1, settled);
    expect(h.said(d1).at(-1)).toBe("agent: answer:yes");
  });

  it("cancels a turn, answering what the agent was asking", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hang" });
    await until(m, d1, (s) => s.status === "working");
    await expect(m.send(h.value, { chatId: d1, agentId: "fake", text: "more" })).rejects.toThrow(
      "still working",
    );
    m.cancel(d1);
    const state = await until(m, d1, settled);
    expect(state.status).toBe("idle");
    expect(h.said(d1)).toEqual(["user: hang"]);
  });

  it("cancels a message before it reaches the agent", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    await until(m, d1, settled);

    // Cancelled while the message is still being saved: the prompt never goes out.
    const release = h.hold();
    const sent = m.send(h.value, { chatId: d1, agentId: "fake", text: "hang" });
    await until(m, d1, (s) => s.status === "working");
    m.cancel(d1);
    release();
    await sent;
    const state = await until(m, d1, settled);
    expect(state.status).toBe("idle");
    expect(state.turn!.endedAt).not.toBeNull();
    expect(h.said(d1).at(-1)).toBe("user: hang");

    // The agent is still there for the next one.
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "again" });
    await until(m, d1, settled);
    expect(h.said(d1).at(-1)).toBe("agent: blocks:1 said:again");
  });

  it("starts no agent for a message cancelled before it started one", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    const release = h.hold();
    const sent = m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    await until(m, d1, (s) => s.status === "starting");
    m.cancel(d1);
    release();
    await sent;
    const state = await until(m, d1, settled);
    expect(state).toMatchObject({ status: "idle", error: null });
    expect(state.turn!.endedAt).not.toBeNull();
    expect(h.opened()).toBe(0);
  });

  it("starts no agent for a workspace that closed while the message was saved", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    const release = h.hold();
    const sent = m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    await until(m, d1, (s) => s.status === "starting");
    await m.closeWorkspace("workspace");
    release();
    await sent;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(h.opened()).toBe(0);
  });

  it("answers a permission asked after cancelling without waiting for it", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    const statuses: string[] = [];
    m.subscribe(d1, (s) => statuses.push(s.status));
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "late" });
    await until(m, d1, (s) => s.status === "working");
    m.cancel(d1);
    const state = await until(m, d1, settled);
    expect(state).toMatchObject({ status: "idle", permission: null });
    expect(statuses).not.toContain("waiting");
    expect(h.said(d1).at(-1)).toBe("agent: answer:cancelled");
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "again" });
    await until(m, d1, settled);
    expect(h.said(d1).at(-1)).toBe("agent: blocks:1 said:again");
  });

  it("reports an agent that stops, and starts another for the next message", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "crash" });
    const state = await until(m, d1, settled);
    expect(state.error).toEqual({ kind: "failed", message: "Fake stopped: something broke" });
    expect(h.closed()).toBe(1);

    await m.send(h.value, { chatId: d1, agentId: "fake", text: "back" });
    await until(m, d1, settled);
    // A new process, so it is told what came before.
    expect(h.said(d1).at(-1)).toBe("agent: blocks:2 said:back");
  });

  it("says how to sign in when the agent is not signed in", async () => {
    const m = make([agent({ FAKE_AUTH: "1" })]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    const state = await until(m, d1, settled);
    expect(state.error).toEqual({
      kind: "auth",
      message: "Fake is not signed in. Run `fake login`.",
    });
  });

  it("says what to install when the command is missing", async () => {
    const m = make([{ ...agent(), command: "lydie-no-such-command" }]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    const state = await until(m, d1, settled);
    expect(state.error?.kind).toBe("not-installed");
    expect(state.error?.message).toContain("Install Fake");
  });

  it("refuses an agent that cannot reach the workspace", async () => {
    const m = make([agent({ FAKE_NO_HTTP: "1" })]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    const state = await until(m, d1, settled);
    expect(state.error?.message).toContain("MCP servers over HTTP");
    expect(h.closed()).toBe(0);
  });

  it("lists agents with how each signs in", async () => {
    const m = make([agent()]);
    expect(await m.agents()).toEqual([
      {
        id: "fake",
        name: "Fake",
        signIn: "Run `fake login`.",
        options: [],
        account: null,
      },
    ]);
  });

  it("finds the agents whose command is on this computer", async () => {
    const m = make([
      agent(),
      { ...agent(), id: "missing", command: "lydie-no-such-command" },
      { ...agent(), id: "fetched", detect: "lydie-no-such-command" },
      { ...agent(), id: "had", command: "lydie-no-such-command", detect: process.execPath },
    ]);
    expect(await m.installed()).toEqual(["fake", "had"]);
  });

  it("offers the agent's models once it has run, and runs a chat on the one picked", async () => {
    const kept: Record<string, unknown>[] = [];
    manager = createAgentManager({
      client: { name: "lydie-test", version: "0" },
      cwd: async () => tmpdir(),
      env: async () => ({ ...process.env }),
      agents: [agent()],
      optionsCache: { read: async () => ({}), write: async (all) => void kept.push(all) },
    });
    const m = manager;
    const h = host();
    // Picked before the agent has ever started: applied when it does.
    const chat = await m.create(h.value, { agentId: "fake", options: { model: "smart" } });
    await m.send(h.value, { chatId: chat.id, agentId: "fake", text: "model" });
    await until(m, chat.id, settled);
    expect(h.said(chat.id).at(-1)).toBe("agent: model:smart");
    const [info] = await m.agents();
    expect(info!.options).toEqual([
      {
        id: "model",
        name: "Model",
        category: "model",
        value: "fast",
        choices: [
          { value: "fast", name: "Fast", description: "Quick answers" },
          { value: "smart", name: "Smart", description: "Hard problems" },
        ],
      },
    ]);
    expect(kept.at(-1)).toEqual({ fake: info!.options });

    // Changed while the agent runs: it is told at once, and the chat remembers.
    await m.setOption(h.value, chat.id, "model", "fast");
    await m.send(h.value, { chatId: chat.id, agentId: "fake", text: "model" });
    await until(m, chat.id, settled);
    expect(h.said(chat.id).at(-1)).toBe("agent: model:fast");
    expect((await m.chats(h.value))[0]!.options).toEqual({ model: "fast" });
  });

  it("stops a workspace's agents when it closes", async () => {
    const m = make([agent()]);
    const h = host();
    const d1 = (await m.create(h.value, { agentId: "fake" })).id;
    await m.send(h.value, { chatId: d1, agentId: "fake", text: "hi" });
    await until(m, d1, settled);
    await m.closeWorkspace("workspace");
    expect(h.closed()).toBe(1);
    expect(m.state(d1).status).toBe("idle");
  });
});

describe("a workspace's chats", () => {
  it("lists them newest first, named after their first message", async () => {
    const m = make([agent()]);
    const h = host();
    const lists: string[][] = [];
    m.subscribeChats(h.value, (chats) => lists.push(chats.map((c) => c.title)));
    const first = await m.create(h.value, { agentId: "fake" });
    const second = await m.create(h.value, { agentId: "fake" });
    expect(first.title).toBe("New chat");
    await m.send(h.value, { chatId: first.id, agentId: "fake", text: "Plan the trip\nto Lisbon" });
    await until(m, first.id, settled);
    expect((await m.chats(h.value)).map((c) => c.title)).toEqual(["Plan the trip", "New chat"]);
    expect(lists.at(-1)).toEqual(["Plan the trip", "New chat"]);

    await m.rename(h.value, second.id, "  Ideas ");
    expect(h.stored.get(second.id)?.title).toBe("Ideas");
    await expect(m.create(h.value, { agentId: "nobody" })).rejects.toThrow("Unknown agent");
  });

  it("tells whoever shows a chat about each message", async () => {
    const m = make([agent()]);
    const h = host();
    const chat = await m.create(h.value, { agentId: "fake" });
    const seen: number[] = [];
    m.subscribeMessages(h.value, chat.id, (messages) => seen.push(messages.length));
    await m.send(h.value, { chatId: chat.id, agentId: "fake", text: "tool" });
    await until(m, chat.id, settled);
    // The last message is told twice: when it is said, and when the turn's steps join it.
    expect(seen).toEqual([0, 1, 2, 3, 3]);
    expect((await m.messages(h.value, chat.id)).map((x) => x.role)).toEqual([
      "user",
      "agent",
      "agent",
    ]);
  });

  it("are still there after a restart, and the agent is told what was said", async () => {
    const h = host();
    const before = make([agent()]);
    const chat = await before.create(h.value, { agentId: "fake" });
    await before.send(h.value, { chatId: chat.id, agentId: "fake", text: "remember this" });
    await until(before, chat.id, settled);
    await before.closeAll();

    const after = make([agent()]);
    expect((await after.messages(h.value, chat.id)).map((x) => x.text)).toEqual([
      "remember this",
      "blocks:2 said:remember this",
    ]);
    await after.send(h.value, { chatId: chat.id, agentId: "fake", text: "and now?" });
    await until(after, chat.id, settled);
    // A new process: it gets the conversation so far before the message.
    expect(h.said(chat.id).at(-1)).toBe("agent: blocks:2 said:and now?");
  });

  it("removes a chat with its agent and what was said", async () => {
    const m = make([agent()]);
    const h = host();
    const chat = await m.create(h.value, { agentId: "fake" });
    await m.send(h.value, { chatId: chat.id, agentId: "fake", text: "hi" });
    await until(m, chat.id, settled);
    await m.remove(h.value, chat.id);
    expect(h.stored.size).toBe(0);
    expect(h.closed()).toBe(1);
    expect(await m.chats(h.value)).toEqual([]);
    await expect(m.send(h.value, { chatId: chat.id, agentId: "fake", text: "hi" })).rejects.toThrow(
      "no longer exists",
    );
  });
});

describe("tool calls", () => {
  it("reads Lydie's tool out of the names agents give it", () => {
    expect(toolName({ name: "mcp__lydie__create_doc", title: "lydie: create_doc" })).toBe(
      "create_doc",
    );
    expect(toolName({ title: "lydie: search" })).toBe("search");
    expect(toolName({ title: "lydie.update_doc" })).toBe("update_doc");
    expect(toolName({ name: "ToolSearch", title: "ToolSearch" })).toBe("ToolSearch");
    expect(toolName({ title: "Read a file" })).toBeNull();
  });

  it("takes what a call is about from its input", () => {
    expect(toolSubject({ title: " Trip to Lisbon ", markdown: "…" })).toBe("Trip to Lisbon");
    expect(toolSubject({ query: "invoices" })).toBe("invoices");
    expect(toolSubject({})).toBeNull();
    expect(toolSubject(undefined)).toBeNull();
    expect(toolDocId({ id: "01a20519-62f0-70b6-9fd3-549920864b73" })).toBe(
      "01a20519-62f0-70b6-9fd3-549920864b73",
    );
    expect(toolDocId({ id: "Groceries" })).toBeNull();
    expect(toolDocId({ databaseId: "01a20519-62f0-70b6-9fd3-549920864b73", rows: [] })).toBe(
      "01a20519-62f0-70b6-9fd3-549920864b73",
    );
  });

  it("reads what an agent lets a chat choose, grouped or not", () => {
    expect(
      chatOptions([
        { id: "mode", type: "toggle" },
        { id: "one", type: "select", options: [{ value: "a", name: "A" }] },
        {
          id: "model",
          name: "Model",
          category: "model",
          type: "select",
          currentValue: "b",
          options: [{ group: "x", options: [{ value: "a", name: "A" }, { value: "b" }] }],
        },
      ]),
    ).toEqual([
      {
        id: "model",
        name: "Model",
        category: "model",
        value: "b",
        choices: [
          { value: "a", name: "A", description: null },
          { value: "b", name: "b", description: null },
        ],
      },
    ]);
  });
});
