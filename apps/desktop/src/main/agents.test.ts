import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { WorkspaceChange } from "@lydie/agents";
import { agentsService } from "@lydie/agents/service";
import type { ChatMessage, ChatState, ChatSummary } from "@lydie/agents/service";

import {
  agentKeySecret,
  agentsFromEnv,
  chatDirectory,
  chatHost,
  chatsDirectory,
  createAgents,
  registerAgentsService,
} from "./agents.ts";
import { ServiceRegistry } from "./services.ts";
import { until } from "./test-wait.ts";
import { VaultManager } from "./vaults.ts";

const FAKE = join(import.meta.dir, "../../../../packages/agents/test/fake-agent.ts");
const FAKE_AGENT = {
  id: "fake",
  name: "Fake",
  command: process.execPath,
  args: [FAKE],
  keyEnv: "FAKE_KEY",
  signIn: "Run `fake login`.",
};

const dirs: string[] = [];
let vaults: VaultManager | null = null;

afterEach(async () => {
  await vaults?.closeAll();
  vaults = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lydie-agents-")));
  dirs.push(base);
  const folder = join(base, "vault");
  mkdirSync(folder);
  const dataDir = join(base, "user-data");
  const stored = new Map<string, string>();
  const secrets = {
    get: async (key: string) => stored.get(key) ?? null,
    set: async (key: string, value: string) => void stored.set(key, value),
    delete: async (key: string) => void stored.delete(key),
  };
  const made = createAgents({ dataDir, version: "0", secrets, agents: [FAKE_AGENT] });
  vaults = new VaultManager({ dataDir, onClose: (f) => made.closeWorkspace(f) });
  const host = await vaults.acquire(folder, "window");
  const services = new ServiceRegistry();
  registerAgentsService(services, made, async () => chatHost(host, dataDir), secrets);
  const caller = { windowId: "window" };
  const request = (method: string, input: unknown) =>
    services.request(agentsService.name, method, input, caller);
  const chat = (await request("create", { agentId: "fake" })) as ChatSummary;
  const settled = () =>
    new Promise<ChatState>((resolve) => {
      const off = services.subscribe(
        agentsService.name,
        "chat",
        { chatId: chat.id },
        (event) => {
          const state = event as ChatState;
          if (state.agentId === null || (state.status !== "idle" && state.status !== "error")) {
            return;
          }
          queueMicrotask(() => off());
          resolve(state);
        },
        caller,
      );
    });
  return { base, folder, dataDir, host, stored, chat, request, settled };
}

test("a chat is kept in the person's data folder, not among the notes", async () => {
  const { folder, dataDir, chat, request, settled } = await setup();
  const before = readdirSync(folder).sort();
  await request("send", { chatId: chat.id, agentId: "fake", text: "hello" });
  const state = await settled();
  expect(state.error).toBeNull();
  const messages = (await request("messages", { chatId: chat.id })) as ChatMessage[];
  expect(messages.map((m) => `${m.role}: ${m.text}`)).toEqual([
    "user: hello",
    "agent: blocks:2 said:hello",
  ]);
  expect(await request("chats", null)).toEqual([
    expect.objectContaining({ id: chat.id, title: "hello", agentId: "fake" }),
  ]);
  // One file for the chat, outside the folder; the folder has nothing new.
  const file = join(await chatsDirectory(dataDir, folder), `${chat.id}.json`);
  expect(JSON.parse(readFileSync(file, "utf8")).messages).toHaveLength(2);
  expect(readdirSync(folder).sort()).toEqual(before);

  await request("remove", { chatId: chat.id });
  expect(existsSync(file)).toBe(false);
  expect(await request("chats", null)).toEqual([]);
});

test.skipIf(process.platform === "win32")(
  "a folder's chats stay where earlier versions kept them",
  async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "lydie-agents-")));
    dirs.push(base);
    const folder = join(base, "Vault");
    mkdirSync(folder);
    const link = join(base, "link");
    symlinkSync(folder, link);
    // The SHA-256 of the real path, as every release so far computed it.
    const hash = createHash("sha256").update(realpathSync(folder)).digest("hex").slice(0, 24);
    expect(await chatsDirectory(base, folder)).toBe(join(base, "chats", hash));
    expect(await chatsDirectory(base, link)).toBe(join(base, "chats", hash));
  },
);

test.skipIf(process.platform !== "win32")(
  "a folder has one chat history however its path is written",
  async () => {
    const base = mkdtempSync(join(tmpdir(), "lydie-agents-"));
    dirs.push(base);
    const folder = join(base, "Vault");
    mkdirSync(folder);
    const directory = await chatsDirectory(base, folder);
    expect(await chatsDirectory(base, folder.toLowerCase())).toBe(directory);
    expect(await chatsDirectory(base, folder.toUpperCase())).toBe(directory);
  },
);

test("the agent starts in a directory of its own, outside the folder", async () => {
  const { dataDir, folder, chat } = await setup();
  const dir = await chatDirectory(dataDir, chat.id);
  expect(dir).toBe(join(dataDir, "agents", chat.id));
  expect(existsSync(dir)).toBe(true);
  expect(dir.startsWith(folder)).toBe(false);
});

test("a chat's MCP server answers its own token only, and reports the session", async () => {
  const { host, dataDir } = await setup();
  const mcp = await (await chatHost(host, dataDir)).mcp("chat");
  try {
    const initialize = (token: string) =>
      fetch(mcp.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test-agent", version: "1" },
          },
        }),
      });
    expect((await initialize("wrong")).status).toBe(401);
    expect(mcp.sessions()).toEqual([]);
    const response = await initialize(mcp.token);
    expect(response.status).toBe(200);
    expect(mcp.sessions()).toEqual([response.headers.get("mcp-session-id")!]);
  } finally {
    await mcp.close();
  }
});

test("a chat hears of the pages an agent session changes, not of the person's own", async () => {
  const { host, dataDir } = await setup();
  const seen: WorkspaceChange[] = [];
  const off = (await chatHost(host, dataDir)).changes((change) => void seen.push(change));
  const { workspaceId } = host.vault;
  await host.backend.execute("doc.create", { workspaceId, title: "Mine" });
  const agent = host.vault.runtime.as(
    { type: "agent", app: "fake", id: "s1", onBehalfOf: "local" },
    "*",
    { sessionId: "s1" },
  );
  const made = await agent.doc.create({ workspaceId, title: "Theirs", markdown: "Hello." });
  await agent.doc.delete({ id: made.id });
  // A page made inside a collection is that collection's row.
  const collection = await agent.database.create({ workspaceId, title: "Books" });
  const row = await agent.doc.create({
    workspaceId,
    parentId: collection.database.id,
    title: "Dune",
  });
  const heard = (docId: string, change: string) =>
    seen.some((c) => c.docId === docId && c.change === change);
  await until(() => heard(made.id, "trashed") && heard(row.id, "created"));
  off();
  expect(seen.filter((c) => c.docId === made.id)).toEqual([
    { sessionId: "s1", docId: made.id, change: "created", rowOf: null },
    { sessionId: "s1", docId: made.id, change: "edited", rowOf: null },
    { sessionId: "s1", docId: made.id, change: "trashed", rowOf: null },
  ]);
  expect(seen).toContainEqual({
    sessionId: "s1",
    docId: row.id,
    change: "created",
    rowOf: collection.database.id,
  });
});

test("an API key is kept in the secret store and only its presence is reported", async () => {
  const { request, stored } = await setup();
  const before = (await request("agents", null)) as { id: string; hasKey: boolean }[];
  expect(before).toEqual([expect.objectContaining({ id: "fake", hasKey: false })]);
  const after = await request("setKey", { agentId: "fake", key: "sk-test" });
  expect(after).toEqual([expect.objectContaining({ id: "fake", hasKey: true })]);
  expect(JSON.stringify(after)).not.toContain("sk-test");
  expect(stored.get(agentKeySecret("fake"))).toBe("sk-test");
  await request("setKey", { agentId: "fake", key: null });
  expect(stored.has(agentKeySecret("fake"))).toBe(false);
  await expect(request("setKey", { agentId: "nobody", key: "x" })).rejects.toThrow("no API key");
});

test("requests name a chat by its id, nothing else", async () => {
  const { request } = await setup();
  await expect(
    request("send", { chatId: "../../etc", agentId: "fake", text: "hi" }),
  ).rejects.toThrow();
  await expect(request("remove", { chatId: "../../etc" })).rejects.toThrow();
});

test("LYDIE_AGENTS replaces the built-in agents", () => {
  expect(agentsFromEnv(undefined)).toBeUndefined();
  expect(agentsFromEnv(JSON.stringify([FAKE_AGENT]))).toEqual([FAKE_AGENT]);
  expect(() => agentsFromEnv('[{"id":"x"}]')).toThrow("LYDIE_AGENTS");
});
