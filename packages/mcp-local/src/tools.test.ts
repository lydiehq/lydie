// Every tool the server lists, called in process (the SDK's in-memory transport) against a real
// vault: minimal valid inputs succeed with a well-formed result, bad inputs are tool errors.
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openVault } from "@lydie/bridge-fs";
import type { Vault } from "@lydie/bridge-fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { vaultWorkspace } from "./control.ts";
import { agentActor, createMcpServer, SERVER_NAME, VERSION } from "./server.ts";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

type Result = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
};

async function setup(options: { workspace?: boolean } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lydie-mcp-tools-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true }));
  const folder = join(base, "vault");
  mkdirSync(folder);
  writeFileSync(join(folder, "Existing.md"), "---\nkeep: yes\n---\nOriginal text.\n");
  const vault: Vault = await openVault({
    folder,
    databasePath: join(base, "db.sqlite"),
    watch: false,
  });
  cleanups.push(() => vault.close());
  const server = createMcpServer(vault.runtime, {
    sessionId: "session-1",
    ...(options.workspace === false ? {} : { workspace: vaultWorkspace(vault) }),
  });
  const client = new Client({ name: "tool-tester", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  // Listing first makes the client validate every structuredContent against its outputSchema.
  const { tools } = await client.listTools();
  const raw = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as Result;
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await raw(name, args);
    if (result.isError) throw new Error(`${name}: ${result.content[0]?.text}`);
    return result;
  };
  const out = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>) =>
    JSON.parse((await call(name, args)).content[0]!.text) as T;
  const errorOf = async (name: string, args: Record<string, unknown>) => {
    const result = await raw(name, args);
    expect(result.isError).toBe(true);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]!.type).toBe("text");
    return (JSON.parse(result.content[0]!.text) as { error: { code: string; message: string } })
      .error;
  };
  const existingId = (await vault.store.listTree(vault.workspaceId)).find(
    (d) => d.title === "Existing",
  )!.id;
  return { base, folder, vault, server, client, tools, raw, call, out, errorOf, existingId };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Objects in a result that look like documents (a UUID id and a string title).
function docsIn(value: unknown, found: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) for (const item of value) docsIn(item, found);
  else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.id === "string" && UUID.test(record.id) && typeof record.title === "string")
      found.push(record);
    for (const [key, item] of Object.entries(record)) if (key !== "properties") docsIn(item, found);
  }
  return found;
}

test("the server names itself, sends the instructions and lists only tools with object schemas", async () => {
  const { client, tools } = await setup();
  expect(client.getServerVersion()).toMatchObject({ name: SERVER_NAME, version: VERSION });
  expect(client.getInstructions()).toBeTruthy();
  expect(tools.length).toBeGreaterThan(20);
  const names = tools.map((t) => t.name);
  expect(new Set(names).size).toBe(names.length);
  for (const tool of tools) {
    expect(tool.name).toMatch(/^[a-z_]+$/);
    expect(tool.description).toBeTruthy();
    expect(tool.inputSchema.type).toBe("object");
    if (tool.outputSchema) expect(tool.outputSchema.type).toBe("object");
  }
  expect(names).toContain("whoami");
  expect(names).toContain("update_doc");
});

test("a query that names no time zone goes by the device's days", async () => {
  const zone = process.env.TZ;
  cleanups.push(() => {
    setSystemTime();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  process.env.TZ = "Europe/Copenhagen";
  setSystemTime(new Date("2026-02-28T23:30:00.000Z"));
  const { out } = await setup();
  const { database } = await out<{ database: { id: string } }>("create_database", { title: "Log" });
  const databaseId = database.id;
  await out("change_database_schema", {
    databaseId,
    add: [{ name: "Created", type: "createdTime" }],
  });
  await out("write_database_rows", { databaseId, rows: [{ title: "Row" }] });
  const { groups } = await out<{ groups: { key: string }[] }>("query_database", {
    databaseId,
    view: { config: { groupBy: { propertyId: "Created", dateBucket: "day" } } },
  });
  expect(groups.map((g) => g.key)).toEqual(["2026-03-01"]);
});

test("every listed tool runs with a minimal valid input and returns a well-formed result", async () => {
  const { tools, call, out, existingId } = await setup();
  const sha256 = createHash("sha256").update("hello").digest("hex");

  // Fixtures the later inputs refer to.
  const doc = await out<{ id: string }>("create_doc", { title: "Fixture", markdown: "Body.\n" });
  const db = await out<{ database: { id: string } }>("create_database", { title: "Shelf" });
  const attachment = await out<{ id: string }>("create_attachment", {
    filename: "hello.txt",
    contentType: "text/plain",
    size: 5,
    sha256,
  });
  const thread = await out<{ id: string }>("create_thread", { documentId: doc.id, body: "Hi." });
  // A saved version to read and restore.
  await out("update_doc", { id: existingId, markdown: "Second text.\n" });
  const { versions: versionList } = await out<{ versions: { id: string }[] }>("list_doc_versions", {
    id: existingId,
  });
  const toDelete = await out<{ id: string }>("create_doc", { title: "Doomed" });

  const inputs: Record<string, () => Record<string, unknown>> = {
    whoami: () => ({}),
    create_doc: () => ({}),
    move_doc: () => ({ id: doc.id, parentId: null }),
    delete_doc: () => ({ id: toDelete.id }),
    restore_doc: () => ({ id: toDelete.id }),
    update_doc: () => ({ id: doc.id, title: "Fixture 2" }),
    fetch_doc: () => ({ id: doc.id }),
    list_docs: () => ({}),
    search: () => ({ query: "Original" }),
    list_backlinks: () => ({ id: doc.id }),
    list_outgoing_links: () => ({ id: doc.id }),
    list_doc_versions: () => ({ id: existingId }),
    get_doc_version: () => ({ id: existingId, versionId: versionList[0]!.id }),
    restore_doc_version: () => ({ id: existingId, versionId: versionList[0]!.id }),
    create_attachment: () => ({ filename: "a.txt", contentType: "text/plain", size: 5, sha256 }),
    get_attachment: () => ({ id: attachment.id }),
    list_attachments: () => ({}),
    delete_attachment: () => ({ id: attachment.id }),
    create_thread: () => ({ documentId: doc.id, body: "Another." }),
    reply_to_thread: () => ({ threadId: thread.id, body: "Reply." }),
    resolve_thread: () => ({ id: thread.id }),
    list_session_changes: () => ({}),
    list_activity: () => ({}),
    create_database: () => ({}),
    get_database: () => ({ id: db.database.id }),
    list_databases: () => ({}),
    query_database: () => ({ databaseId: db.database.id }),
    write_database_rows: () => ({ databaseId: db.database.id, rows: [{ title: "Row" }] }),
    change_database_schema: () => ({ databaseId: db.database.id }),
    change_database_views: () => ({ databaseId: db.database.id }),
    add_to_inbox: () => ({ markdown: "Captured." }),
    install_template: () => ({ template: "reading-list" }),
    // Last: it reverts everything this session did.
    undo_session: () => ({}),
  };
  expect(versionList.length).toBeGreaterThan(0);

  // A new tool in the contract needs a minimal input here.
  const listed = tools.map((t) => t.name);
  expect(listed.filter((name) => !(name in inputs))).toEqual([]);

  // Called in the order above (undo_session last), so every fixture is still there.
  for (const [name, input] of Object.entries(inputs)) {
    if (!listed.includes(name)) continue;
    const tool = tools.find((t) => t.name === name)!;
    const result = await call(name, input());
    expect(result.isError).toBeFalsy();
    expect(result.content).toHaveLength(1);
    expect(result.content[0]!.type).toBe("text");
    const parsed = JSON.parse(result.content[0]!.text) as unknown;
    if (tool.outputSchema) {
      // The client already validated it against outputSchema; the text says the same.
      expect(result.structuredContent).toEqual(parsed as never);
    }
    // Locally there is no page to link to (contract AGENTS.md, LYD-446): no document has a url.
    for (const found of docsIn(parsed)) expect(found.url).toBeUndefined();
  }
});

test("invalid inputs are tool errors with the contract's envelope, and the server keeps serving", async () => {
  const { raw, errorOf, call, existingId } = await setup();
  // Unknown tool.
  expect((await errorOf("no_such_tool", {})).code).toBeTruthy();
  // Missing required, wrong types, bad formats, unknown keys.
  expect((await errorOf("fetch_doc", {})).code).toBe("invalid_input");
  expect((await errorOf("fetch_doc", { id: 42 })).code).toBe("invalid_input");
  expect((await errorOf("update_doc", { id: existingId, title: "" })).code).toBe("invalid_input");
  expect((await errorOf("update_doc", { id: existingId, edits: [] })).code).toBe("invalid_input");
  expect((await errorOf("search", {})).code).toBe("invalid_input");
  expect((await errorOf("add_to_inbox", { markdown: "x", url: "not a url" })).code).toBe(
    "invalid_input",
  );
  expect((await errorOf("create_doc", { title: "x", nope: 1 })).code).toBe("invalid_input");
  expect(
    (await errorOf("create_attachment", { filename: "a", contentType: "t", size: -1, sha256: "x" }))
      .code,
  ).toBe("invalid_input");
  // A well-formed id that does not exist.
  expect((await errorOf("fetch_doc", { id: "00000000-0000-4000-8000-000000000000" })).code).toBe(
    "not_found",
  );
  // Arguments omitted entirely.
  const noArgs = (await raw("fetch_doc", undefined as never)) as Result;
  expect(noArgs.isError).toBe(true);
  // Still serving.
  expect((await call("fetch_doc", { id: existingId })).isError).toBeFalsy();
});

test("update_doc sets the title, the properties, the body, or all three", async () => {
  const { folder, out, errorOf, vault, existingId } = await setup();
  const read = (name: string) => readFileSync(join(folder, `${name}.md`), "utf8");
  const fetch = (id: string) =>
    out<{
      document: { title: string; properties: Record<string, unknown> };
      body: { markdown: string } | null;
    }>("fetch_doc", { id }).then(({ document, body }) => ({ ...document, body }));

  await out("update_doc", { id: existingId, title: "Renamed" });
  expect(read("Renamed")).toBe("---\nkeep: yes\n---\nOriginal text.\n");
  expect((await fetch(existingId)).title).toBe("Renamed");

  await out("update_doc", { id: existingId, properties: { status: "draft", rating: 3 } });
  expect(read("Renamed")).toContain("status: draft\n");
  expect(read("Renamed")).toContain("rating: 3\n");
  expect(read("Renamed")).toContain("keep: yes\n");
  expect(read("Renamed")).toContain("Original text.\n");
  expect((await fetch(existingId)).properties).toMatchObject({ keep: "yes", status: "draft" });

  await out("update_doc", { id: existingId, markdown: "New body.\n" });
  expect(read("Renamed")).toContain("New body.\n");
  expect(read("Renamed")).not.toContain("Original text.");
  expect(read("Renamed")).toContain("status: draft\n");

  await out("update_doc", {
    id: existingId,
    title: "All three",
    properties: { status: "done" },
    unset: ["rating"],
    markdown: "Final body.\n",
  });
  const all = read("All three");
  expect(all).toContain("status: done\n");
  expect(all).not.toContain("rating:");
  expect(all).toContain("Final body.\n");
  const fetched = await fetch(existingId);
  expect(fetched.title).toBe("All three");
  expect(fetched.properties).not.toHaveProperty("rating");

  // markdown and edits together, or a stale expectedVersion, change nothing.
  const both = await errorOf("update_doc", {
    id: existingId,
    title: "Not applied",
    markdown: "x",
    edits: [{ type: "append", newStr: "y" }],
  });
  expect(both.code).toBe("invalid_input");
  expect((await errorOf("update_doc", { id: existingId })).code).toBe("invalid_input");
  // A stale body version is a conflict, and the rename before it is rolled back.
  const stale = await errorOf("update_doc", {
    id: existingId,
    title: "Not applied",
    markdown: "Lost.\n",
    expectedVersion: "stale-version",
  });
  expect(stale.code).toBe("conflict");
  expect(read("All three")).toContain("Final body.\n");
  expect((await fetch(existingId)).title).toBe("All three");
  // The version a body write returns is the one to pass next.
  const { version } = await out<{ version: string }>("update_doc", {
    id: existingId,
    markdown: "Versioned.\n",
  });
  await out("update_doc", { id: existingId, markdown: "Next.\n", expectedVersion: version });
  expect(read("All three")).toContain("Next.\n");
  expect((await vault.store.listTree(vault.workspaceId)).map((d) => d.title)).not.toContain(
    "Not applied",
  );
});

test("calls run as the agent in the MCP session, defaulting to the vault's workspace", async () => {
  const { out, vault } = await setup();
  const created = await out<{ createdBy: string; workspaceId: string }>("create_doc", {
    title: "Mine",
  });
  expect(created.createdBy).toBe("agent:tool-tester:session-1:local");
  expect(created.workspaceId).toBe(vault.workspaceId);
  const whoami = await out<{ workspace: unknown; user: { id: string } }>("whoami", {});
  expect(whoami.workspace).toEqual(vaultWorkspace(vault));
  expect(whoami.user.id).toBe("local");
});

test("without a workspace the instructions name none and whoami lists no workspace", async () => {
  const { out, client, vault } = await setup({ workspace: false });
  expect(client.getInstructions()).not.toContain(vault.workspaceId);
  const whoami = await out<{ workspace: unknown; workspaces: unknown[] }>("whoami", {});
  expect(whoami.workspace).toBeNull();
  expect(whoami.workspaces).toEqual([]);
  // The workspace id is then explicit.
  const created = await out<{ workspaceId: string }>("create_doc", {
    workspaceId: vault.workspaceId,
    title: "Explicit",
  });
  expect(created.workspaceId).toBe(vault.workspaceId);
});

test("agentActor cleans client names and session ids", () => {
  expect(agentActor("claude code/1.0", { sessionId: "a b", onBehalfOf: "u1" })).toEqual({
    type: "agent",
    app: "claude-code-1.0",
    id: "a-b",
    onBehalfOf: "u1",
  });
  expect(agentActor(undefined, { sessionId: "" })).toEqual({
    type: "agent",
    app: "mcp",
    id: "mcp",
    onBehalfOf: "local",
  });
  expect(agentActor("x".repeat(100), { sessionId: "s" })).toMatchObject({ app: "x".repeat(64) });
});

test("get_database says what is set, and what it says of options and views can be written back", async () => {
  const { out } = await setup();
  type Answer = {
    database: { id: string };
    properties: { name: string; config?: { options?: { id: string; name: string }[] } }[];
    views: { name: string; config?: object }[];
  };
  const made = await out<Answer>("create_database", { title: "Shelf" });
  const databaseId = made.database.id;
  await out("change_database_schema", {
    databaseId,
    add: [
      { name: "Status", type: "select", config: { options: [{ name: "Read", color: "green" }] } },
      { name: "Pages", type: "number" },
    ],
  });
  const filter = { type: "condition", propertyId: "Status", op: "eq", value: "Read" };
  await out("change_database_views", {
    databaseId,
    add: [{ name: "Read", type: "list", config: { filter } }],
  });
  const answer = await out<Answer>("get_database", { id: databaseId });
  const uuid = expect.stringMatching(UUID) as unknown as string;
  const options = [{ id: uuid, name: "Read", color: "green" }];
  expect(answer).toEqual({
    database: { id: databaseId },
    properties: [
      { id: uuid, name: "Name", type: "title", key: "name" },
      { id: uuid, name: "Status", type: "select", key: "Status", config: { options } },
      { id: uuid, name: "Pages", type: "number", key: "Pages" },
    ],
    views: [
      { id: uuid, name: expect.any(String), type: "table" },
      { id: uuid, name: "Read", type: "list", config: { filter: { ...filter, propertyId: uuid } } },
    ],
  } as never);

  const had = answer.properties[1]!.config!.options!;
  await out("change_database_schema", {
    databaseId,
    update: [{ property: "Status", config: { options: [...had, { name: "Want" }] } }],
  });
  const again = await out<Answer>("get_database", { id: databaseId });
  expect(again.properties[1]!.config!.options).toMatchObject([had[0]!, { name: "Want" }]);
});

test("fetch_doc and update_doc take a row's unique id", async () => {
  const { out, errorOf } = await setup();
  const { database } = await out<{ database: { id: string } }>("create_database", {
    title: "Bugs",
  });
  await out("change_database_schema", {
    databaseId: database.id,
    add: [{ name: "ID", type: "uniqueId", key: "number", config: { prefix: "BUG" } }],
  });
  await out("write_database_rows", {
    databaseId: database.id,
    rows: [{ title: "First" }, { title: "Second, see BUG-1" }],
  });
  await out("update_doc", { id: "BUG-1", markdown: "Fixed.\n" });
  const got = await out<{ document: { title: string }; body: { markdown: string } }>("fetch_doc", {
    id: "bug-1",
  });
  expect([got.document.title, got.body.markdown]).toEqual(["First", "Fixed.\n"]);
  expect((await errorOf("fetch_doc", { id: "BUG-9" })).code).toBe("not_found");
});
