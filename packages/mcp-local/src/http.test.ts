// The Streamable HTTP transport: request checks (path, Host, Origin, token), sessions, and close.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openVault } from "@lydie/bridge-fs";
import type { Vault } from "@lydie/bridge-fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { vaultWorkspace } from "./control.ts";
import { startHttpMcp } from "./http.ts";
import type { HttpMcpOptions, HttpMcpServer } from "./http.ts";

const TOKEN = "t".repeat(43);

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function openTestVault(): Promise<Vault> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lydie-mcp-http-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true }));
  const folder = join(base, "vault");
  mkdirSync(folder);
  const vault = await openVault({ folder, databasePath: join(base, "db.sqlite"), watch: false });
  cleanups.push(() => vault.close());
  return vault;
}

async function setup(options: Partial<HttpMcpOptions> = {}) {
  const vault = await openTestVault();
  const server = await startHttpMcp({
    runtime: vault.runtime,
    token: TOKEN,
    workspace: vaultWorkspace(vault),
    ...options,
  });
  cleanups.push(() => server.close());
  return { vault, server };
}

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "raw", version: "1" },
  },
};

const HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
};

function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(url, {
    method: "POST",
    headers: { ...HEADERS, Authorization: `Bearer ${TOKEN}`, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function errorMessage(res: Response): Promise<string> {
  const json = (await res.json()) as { error: { message: string } };
  return json.error.message;
}

// fetch does not let a caller set Host, so this goes through node:http.
function rawRequest(
  port: number,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(INIT));
  });
}

async function connect(
  server: HttpMcpServer,
  name = "agent",
  headers: Record<string, string> = {},
) {
  const client = new Client({ name, version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: { headers: { Authorization: `Bearer ${TOKEN}`, ...headers } },
  });
  await client.connect(transport);
  cleanups.push(() => client.close());
  return { client, transport };
}

test("listens on 127.0.0.1 at /mcp on a free port", async () => {
  const { server } = await setup();
  expect(server.port).toBeGreaterThan(0);
  expect(server.url).toBe(`http://127.0.0.1:${server.port}/mcp`);
  expect(server.sessions()).toEqual([]);
});

test("other paths are not found, even with a token", async () => {
  const { server } = await setup();
  const res = await post(server.url.replace("/mcp", "/other"), INIT);
  expect(res.status).toBe(404);
  expect(await errorMessage(res)).toBe("Not found");
  expect((await post(server.url.replace("/mcp", "/mcp/x"), INIT)).status).toBe(404);
  // A query string is fine.
  const ok = await post(`${server.url}?x=1`, INIT);
  expect(ok.status).toBe(200);
  await ok.body?.cancel();
});

test("the Host must be 127.0.0.1 or localhost on the server's port", async () => {
  const { server } = await setup();
  const base = { ...HEADERS, Authorization: `Bearer ${TOKEN}` };
  for (const host of ["evil.example", `evil.example:${server.port}`, "127.0.0.1", "127.0.0.1:1"]) {
    const res = await rawRequest(server.port, { ...base, Host: host });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body).error.message).toBe("Invalid Host header");
  }
  for (const host of [`127.0.0.1:${server.port}`, `localhost:${server.port}`]) {
    expect((await rawRequest(server.port, { ...base, Host: host })).status).toBe(200);
  }
});

test("a missing or wrong token is a 401 with a Bearer challenge", async () => {
  const { server } = await setup();
  for (const authorization of [
    undefined,
    "",
    TOKEN,
    `Basic ${TOKEN}`,
    "Bearer ",
    "Bearer wrong",
    `Bearer ${TOKEN}x`,
    `Bearer ${TOKEN.slice(1)}`,
  ]) {
    const res = await fetch(server.url, {
      method: "POST",
      headers: {
        ...HEADERS,
        ...(authorization !== undefined ? { Authorization: authorization } : {}),
      },
      body: JSON.stringify(INIT),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe('Bearer realm="lydie"');
    expect(await errorMessage(res)).toBe("Missing or invalid bearer token");
  }
  // The scheme is case-insensitive.
  const ok = await post(server.url, INIT, { Authorization: `bearer ${TOKEN}` });
  expect(ok.status).toBe(200);
  await ok.body?.cancel();
});

test("an Origin must be in allowedOrigins; requests without one are allowed", async () => {
  const { server } = await setup({ allowedOrigins: ["http://localhost:6274"] });
  const denied = await post(server.url, INIT, { Origin: "https://evil.example" });
  expect(denied.status).toBe(403);
  expect(await errorMessage(denied)).toBe("Origin not allowed");
  expect((await post(server.url, INIT, { Origin: "null" })).status).toBe(403);
  // The Origin is checked before the token.
  expect(
    (await post(server.url, INIT, { Origin: "https://evil.example", Authorization: "" })).status,
  ).toBe(403);
  const allowed = await post(server.url, INIT, { Origin: "http://localhost:6274" });
  expect(allowed.status).toBe(200);
  await allowed.body?.cancel();
  const { client } = await connect(server, "inspector", { Origin: "http://localhost:6274" });
  expect((await client.listTools()).tools.length).toBeGreaterThan(0);
});

test("a session starts with initialize; other requests without one are rejected", async () => {
  const { server } = await setup();
  const list = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };
  const notInit = await post(server.url, list);
  expect(notInit.status).toBe(400);
  expect(await errorMessage(notInit)).toBe("Start a session with an initialize request");
  const get = await fetch(server.url, {
    headers: { Accept: "text/event-stream", Authorization: `Bearer ${TOKEN}` },
  });
  expect(get.status).toBe(400);
  await get.body?.cancel();
  const unknown = await post(server.url, list, { "Mcp-Session-Id": "not-a-session" });
  expect(unknown.status).toBe(404);
  expect(await errorMessage(unknown)).toBe("Unknown session");
  expect(server.sessions()).toEqual([]);
});

test("a malformed body is a 400 parse error, not a crash", async () => {
  const { server } = await setup();
  const res = await post(server.url, "{not json");
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32700);
  const empty = await post(server.url, "");
  expect(empty.status).toBe(400);
  await empty.body?.cancel();
  // Still serving.
  const ok = await post(server.url, INIT);
  expect(ok.status).toBe(200);
  await ok.body?.cancel();
});

test("a body over 8 MB is refused with 413", async () => {
  const { server } = await setup();
  const res = await post(server.url, JSON.stringify({ ...INIT, pad: "x".repeat(9 * 1024 * 1024) }));
  expect(res.status).toBe(413);
  await res.body?.cancel();
});

test("each session has its own id and actor, and ends on DELETE", async () => {
  const { server, vault } = await setup({ onBehalfOf: "user-7" });
  const a = await connect(server, "claude-code");
  const b = await connect(server, "cursor");
  expect(a.transport.sessionId).toBeTruthy();
  expect(a.transport.sessionId).not.toBe(b.transport.sessionId);
  expect(server.sessions().sort()).toEqual([a.transport.sessionId!, b.transport.sessionId!].sort());

  const whoami = async (client: Client) =>
    (await client.callTool({ name: "whoami", arguments: {} })).structuredContent as {
      actor: { app: string; id: string; onBehalfOf: string };
      user: { id: string };
      sessionId: string;
    };
  const wa = await whoami(a.client);
  expect(wa.actor).toMatchObject({
    app: "claude-code",
    id: a.transport.sessionId,
    onBehalfOf: "user-7",
  });
  expect(wa.user.id).toBe("user-7");
  expect(wa.sessionId).toBe(a.transport.sessionId!);
  expect((await whoami(b.client)).actor.app).toBe("cursor");

  // One session's changes are not the other's.
  await a.client.callTool({ name: "create_doc", arguments: { title: "From A" } });
  const changes = (await b.client.callTool({ name: "list_session_changes", arguments: {} }))
    .structuredContent as { entries: unknown[] };
  expect(changes.entries).toEqual([]);
  expect((await vault.store.listTree(vault.workspaceId)).map((d) => d.title)).toContain("From A");

  await a.transport.terminateSession();
  expect(server.sessions()).toEqual([b.transport.sessionId!]);
  const gone = await post(
    server.url,
    { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} },
    { "Mcp-Session-Id": a.transport.sessionId! },
  );
  expect(gone.status).toBe(404);
  await gone.body?.cancel();
});

test("a taken port is an error, and close() ends sessions and frees the port", async () => {
  const { server } = await setup();
  const vault = await openTestVault();
  await expect(
    startHttpMcp({ runtime: vault.runtime, token: TOKEN, port: server.port }),
  ).rejects.toThrow();

  const { client } = await connect(server);
  expect(server.sessions()).toHaveLength(1);
  await server.close();
  expect(server.sessions()).toEqual([]);
  await expect(client.listTools()).rejects.toThrow();
  const again = await startHttpMcp({ runtime: vault.runtime, token: TOKEN, port: server.port });
  cleanups.push(() => again.close());
  expect(again.port).toBe(server.port);
});

test("closes a session that sat idle, and the client is told it is gone", async () => {
  const { server } = await setup({ idleMs: 50 });
  const res = await post(server.url, INIT);
  const sid = res.headers.get("mcp-session-id")!;
  await res.text();
  expect(server.sessions()).toEqual([sid]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(server.sessions()).toEqual([]);
  const after = await post(
    server.url,
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { "mcp-session-id": sid },
  );
  expect(after.status).toBe(404);
});
