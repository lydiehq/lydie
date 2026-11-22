import { afterEach, describe, expect, it } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentDef } from "./agents.ts";
import { createAgentManager } from "./manager.ts";
import type { AgentManager, ChatHost } from "./manager.ts";
import type { ChatState } from "./service.ts";

const FAKE = join(import.meta.dir, "../test/fake-agent.ts");

function agent(env: Record<string, string> = {}, id = "fake"): AgentDef {
  return {
    id,
    name: "Fake",
    command: process.execPath,
    args: [FAKE],
    env,
    keyEnv: "FAKE_KEY",
    signIn: "Run `fake login`.",
  };
}

function host() {
  const page: string[] = [];
  let mcpClosed = 0;
  const value: ChatHost = {
    key: "workspace",
    workspace: "Notes",
    transcript: async () => page.join("\n\n"),
    append: async (_docId, markdown) => void page.push(markdown),
    mcp: async () => ({
      url: "http://127.0.0.1:1/mcp",
      token: "secret",
      sessions: () => ["session-1"],
      close: async () => void mcpClosed++,
    }),
  };
  return { value, page, closed: () => mcpClosed };
}

let manager: AgentManager | null = null;
afterEach(async () => {
  await manager?.closeAll();
  manager = null;
});

function make(agents: AgentDef[], options: { key?: string } = {}) {
  manager = createAgentManager({
    client: { name: "lydie-test", version: "0" },
    cwd: async () => tmpdir(),
    env: async () => ({ ...process.env }),
    key: async () => options.key ?? null,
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
  it("puts the message and the reply in the page", async () => {
    const m = make([agent()]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "hello\nthere" });
    expect(h.page).toEqual(["> hello\n> there"]);
    const state = await until(m, "d1", settled);
    expect(state.error).toBeNull();
    // The first message of a process comes with the instructions block.
    expect(h.page[1]).toBe("blocks:2 said:hello\nthere");
    expect(state.sessionIds).toEqual(["session-1"]);
    expect(state.text).toBe("");

    await m.send(h.value, { docId: "d1", agentId: "fake", text: "again" });
    await until(m, "d1", settled);
    expect(h.page[3]).toBe("blocks:1 said:again");
  });

  it("streams the reply before it is saved", async () => {
    const m = make([agent()]);
    const h = host();
    const streamed = until(m, "d1", (s) => s.text === "one ");
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "slow" });
    expect((await streamed).status).toBe("working");
    await until(m, "d1", settled);
    expect(h.page.at(-1)).toBe("one two");
  });

  it("saves what was written before a tool call as its own block", async () => {
    const m = make([agent()]);
    const h = host();
    const tools: string[] = [];
    m.subscribe("d1", (s) => {
      for (const t of s.tools) tools.push(`${t.title}:${t.status}`);
    });
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "tool" });
    const state = await until(m, "d1", settled);
    expect(h.page).toEqual(["> tool", "Looking.", "Found it."]);
    expect(tools).toContain("Search pages:pending");
    expect(tools).toContain("Search pages:completed");
    expect(state.tools).toEqual([]);
  });

  it("asks before the agent does something, and passes the answer on", async () => {
    const m = make([agent()]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "ask" });
    const waiting = await until(m, "d1", (s) => s.status === "waiting");
    expect(waiting.permission?.title).toBe("Create a page");
    expect(waiting.permission?.options.map((o) => o.kind)).toEqual(["allow_once", "reject_once"]);
    m.permit("d1", waiting.permission!.id, "yes");
    await until(m, "d1", settled);
    expect(h.page.at(-1)).toBe("answer:yes");
  });

  it("cancels a turn, answering what the agent was asking", async () => {
    const m = make([agent()]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "hang" });
    await until(m, "d1", (s) => s.status === "working");
    await expect(m.send(h.value, { docId: "d1", agentId: "fake", text: "more" })).rejects.toThrow(
      "still working",
    );
    m.cancel("d1");
    const state = await until(m, "d1", settled);
    expect(state.status).toBe("idle");
    expect(h.page).toEqual(["> hang"]);
  });

  it("reports an agent that stops, and starts another for the next message", async () => {
    const m = make([agent()]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "crash" });
    const state = await until(m, "d1", settled);
    expect(state.error).toEqual({ kind: "failed", message: "Fake stopped: something broke" });
    expect(h.closed()).toBe(1);

    await m.send(h.value, { docId: "d1", agentId: "fake", text: "back" });
    await until(m, "d1", settled);
    // A new process, so it is told what came before.
    expect(h.page.at(-1)).toBe("blocks:2 said:back");
  });

  it("says how to sign in when the agent is not signed in", async () => {
    const m = make([agent({ FAKE_AUTH: "1" })]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "hi" });
    const state = await until(m, "d1", settled);
    expect(state.error).toEqual({
      kind: "auth",
      message: "Fake is not signed in. Run `fake login`.",
    });
  });

  it("says what to install when the command is missing", async () => {
    const m = make([{ ...agent(), command: "lydie-no-such-command" }]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "hi" });
    const state = await until(m, "d1", settled);
    expect(state.error?.kind).toBe("not-installed");
    expect(state.error?.message).toContain("Install Fake");
  });

  it("refuses an agent that cannot reach the workspace", async () => {
    const m = make([agent({ FAKE_NO_HTTP: "1" })]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "hi" });
    const state = await until(m, "d1", settled);
    expect(state.error?.message).toContain("MCP servers over HTTP");
    expect(h.closed()).toBe(0);
  });

  it("lists agents with whether a key is stored, never the key", async () => {
    const m = make([agent()], { key: "sk-123" });
    expect(await m.agents()).toEqual([
      { id: "fake", name: "Fake", keyName: "FAKE_KEY", hasKey: true, signIn: "Run `fake login`." },
    ]);
  });

  it("stops a workspace's agents when it closes", async () => {
    const m = make([agent()]);
    const h = host();
    await m.send(h.value, { docId: "d1", agentId: "fake", text: "hi" });
    await until(m, "d1", settled);
    await m.closeWorkspace("workspace");
    expect(h.closed()).toBe(1);
    expect(m.state("d1").status).toBe("idle");
  });
});
