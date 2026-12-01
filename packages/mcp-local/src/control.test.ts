// The desktop toggle (createMcpControl), the bearer token file and the vault's workspace.
import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openVault } from "@lydie/bridge-fs";
import type { McpStatus, Vault } from "@lydie/bridge-fs";

import { createMcpControl, loadOrCreateToken, tokenPathFor, vaultWorkspace } from "./control.ts";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "lydie-mcp-control-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

async function setup(options: { port?: number; allowedOrigins?: string[] } = {}) {
  const base = tempDir();
  const folder = join(base, "My vault");
  mkdirSync(folder);
  const vault: Vault = await openVault({
    folder,
    databasePath: join(base, "db.sqlite"),
    watch: false,
  });
  cleanups.push(() => vault.close());
  const dataDir = join(base, "data");
  const mcp = createMcpControl(vault, { dataDir, ...options });
  cleanups.push(() => mcp.close());
  return { base, folder, vault, dataDir, mcp };
}

const ping = (url: string, token: string, headers: Record<string, string> = {}) =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "x", version: "1" },
      },
    }),
  });

test("tokenPathFor hashes the real folder path into the data directory", () => {
  const base = tempDir();
  const folder = join(base, "vault");
  mkdirSync(folder);
  const link = join(base, "link");
  symlinkSync(folder, link);
  const path = tokenPathFor(folder, join(base, "data"));
  expect(path).toMatch(/[\\/]data[\\/]mcp[\\/][0-9a-f]{24}\.token$/);
  expect(tokenPathFor(link, join(base, "data"))).toBe(path);
  const other = join(base, "other");
  mkdirSync(other);
  expect(tokenPathFor(other, join(base, "data"))).not.toBe(path);
  expect(() => tokenPathFor(join(base, "missing"), base)).toThrow();
});

test("loadOrCreateToken creates a private token once and replaces one that is too short", async () => {
  const path = join(tempDir(), "deep", "mcp", "x.token");
  const token = await loadOrCreateToken(path);
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(readFileSync(path, "utf8")).toBe(`${token}\n`);
  // Windows has no POSIX modes; the user's profile folder is private there.
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(await loadOrCreateToken(path)).toBe(token);

  await writeFile(path, "short\n");
  const replaced = await loadOrCreateToken(path);
  expect(replaced).not.toBe("short");
  expect(replaced).toHaveLength(43);
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);

  // A token someone wrote by hand (32+ characters) is kept, trimmed.
  await writeFile(path, `  ${"k".repeat(40)}  \n`, { mode: 0o644 });
  expect(await loadOrCreateToken(path)).toBe("k".repeat(40));
});

test("vaultWorkspace names the workspace after the folder", () => {
  expect(vaultWorkspace({ folder: "/Users/x/Notes/Work", workspaceId: "w1" })).toEqual({
    id: "w1",
    name: "Work",
  });
});

test("is off until enabled; enabling starts a server that takes the token", async () => {
  const { mcp, dataDir, folder } = await setup();
  const tokenPath = tokenPathFor(folder, dataDir);
  expect(mcp.status()).toEqual({ running: false, url: null, tokenPath, error: null });
  // No token until the server starts or it is asked for.
  expect(() => statSync(tokenPath)).toThrow();

  const status = await mcp.setEnabled(true);
  expect(status).toMatchObject({ running: true, tokenPath, error: null });
  expect(status.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  expect(mcp.status()).toEqual(status);
  const token = await mcp.token();
  expect(readFileSync(tokenPath, "utf8").trim()).toBe(token);
  const res = await ping(status.url!, token);
  expect(res.status).toBe(200);
  await res.body?.cancel();
  expect((await ping(status.url!, "wrong")).status).toBe(401);
});

test("enabling twice, or concurrently, keeps one server; disabling when off is a no-op", async () => {
  const { mcp } = await setup();
  const seen: McpStatus[] = [];
  mcp.subscribe((s) => seen.push(s));
  expect((await mcp.setEnabled(false)).running).toBe(false);
  expect(seen).toEqual([]);

  const [a, b] = await Promise.all([mcp.setEnabled(true), mcp.setEnabled(true)]);
  expect(a.url).toBe(b.url);
  expect((await mcp.setEnabled(true)).url).toBe(a.url);
  expect(seen.map((s) => s.running)).toEqual([true]);

  // Off then on in a row run in order.
  const [off, on] = await Promise.all([mcp.setEnabled(false), mcp.setEnabled(true)]);
  expect(off.running).toBe(false);
  expect(on.running).toBe(true);
  expect(seen.map((s) => s.running)).toEqual([true, false, true]);
});

test("listeners hear every change until they unsubscribe", async () => {
  const { mcp } = await setup();
  const seen: boolean[] = [];
  const unsubscribe = mcp.subscribe((s) => seen.push(s.running));
  await mcp.setEnabled(true);
  await mcp.setEnabled(false);
  unsubscribe();
  await mcp.setEnabled(true);
  expect(seen).toEqual([true, false]);
});

test("stopping closes the port, and restarting serves with the same token", async () => {
  const { mcp } = await setup();
  const first = await mcp.setEnabled(true);
  const token = await mcp.token();
  const stopped = await mcp.setEnabled(false);
  expect(stopped).toMatchObject({ running: false, url: null, error: null });
  await expect(ping(first.url!, token)).rejects.toThrow();
  const second = await mcp.setEnabled(true);
  expect(await mcp.token()).toBe(token);
  const res = await ping(second.url!, token);
  expect(res.status).toBe(200);
  await res.body?.cancel();
});

test("a fixed port that is taken is reported as an error, not thrown", async () => {
  const blocker = createServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
  const port = (blocker.address() as AddressInfo).port;
  const { mcp } = await setup({ port });
  const status = await mcp.setEnabled(true);
  expect(status.running).toBe(false);
  expect(status.url).toBeNull();
  expect(status.error).toBeTruthy();
  expect(mcp.status()).toEqual(status);

  // Once the port is free, enabling again works and clears the error.
  await new Promise<void>((resolve) => blocker.close(() => resolve()));
  const retried = await mcp.setEnabled(true);
  expect(retried).toMatchObject({
    running: true,
    url: `http://127.0.0.1:${port}/mcp`,
    error: null,
  });
});

test("allowedOrigins reach the HTTP server", async () => {
  const { mcp } = await setup({ allowedOrigins: ["http://localhost:6274"] });
  const { url } = await mcp.setEnabled(true);
  const token = await mcp.token();
  const allowed = await ping(url!, token, { Origin: "http://localhost:6274" });
  expect(allowed.status).toBe(200);
  await allowed.body?.cancel();
  expect((await ping(url!, token, { Origin: "http://localhost:9999" })).status).toBe(403);
});

test("close() waits for a pending start, then stops the server, reports it off and drops listeners", async () => {
  const { mcp } = await setup();
  const seen: boolean[] = [];
  mcp.subscribe((s) => seen.push(s.running));
  const starting = mcp.setEnabled(true);
  await mcp.close();
  const { url } = await starting;
  await expect(ping(url!, await mcp.token())).rejects.toThrow();
  expect(seen).toEqual([true, false]);
  expect(mcp.status()).toMatchObject({ running: false, url: null });
});
