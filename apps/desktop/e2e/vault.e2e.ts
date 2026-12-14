// The data layer in the Electron main process, driven from the renderer through the services
// channel: operations reach the folder, renames on disk keep ids, and MCP serves the vault.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { Platform } from "@lydie/platform";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";

import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");

declare global {
  interface Window {
    lydiePlatform: Platform;
  }
}

let base: string;
let folder: string;
let app: ElectronApplication;
let page: Page;
let workspaceId: string;

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

async function execute<T>(id: string, input: unknown): Promise<T> {
  const result = (await page.evaluate(
    ([id, input]) =>
      window.lydiePlatform.services!.request("lydie-backend", "execute", { id, input }),
    [id, input] as const,
  )) as Result<T>;
  if (!result.ok) throw new Error(`${id}: ${result.error.message}`);
  return result.value;
}

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-vault-")));
  folder = join(base, "vault");
  await mkdir(join(folder, "Projects"), { recursive: true });
  await writeFile(join(folder, "Home.md"), "# Home\n\nSee [[Plan]].\n");
  await writeFile(join(folder, "Projects/Plan.md"), "---\nstatus: draft\n---\nThe plan.\n");

  app = await electron.launch({
    executablePath: electronBinary,
    args: [mainScript, "--diagnostics", `--open-folder=${folder}`],
    // Off: this suite hands the main process text the way a window does.
    env: launchEnv({ LYDIE_USER_DATA: join(base, "user-data"), LYDIE_TEXT_RECOGNITION: "off" }),
  });
  page = await app.firstWindow();
  await page.getByTestId("files").waitFor();
  const info = (await page.evaluate(() =>
    window.lydiePlatform.services!.request("lydie-backend", "info", null),
  )) as { workspaceId: string; mode: string };
  workspaceId = info.workspaceId;
});

afterAll(async () => {
  await app?.close();
  await rm(base, { recursive: true, force: true });
});

describe("vault in the main process", () => {
  it("indexes the folder, with the database outside it", async () => {
    // The window is served while the folder is indexed (`acquireServing`).
    const status = await poll(
      async () =>
        (await page.evaluate(() =>
          window.lydiePlatform.services!.request("lydie-vault", "status", null),
        )) as { state: string; documents: number },
      (s) => s.state === "ready",
    );
    expect(status).toMatchObject({ state: "ready", documents: 3 });
    const tree = await execute<{ entries: { title: string; depth: number }[] }>("doc.listTree", {
      workspaceId,
    });
    expect(tree.entries.map((e) => `${e.depth}:${e.title}`)).toEqual([
      "0:Home",
      "0:Projects",
      "1:Plan",
    ]);
  });

  it("runs operations and writes the files", async () => {
    const doc = await execute<{ id: string }>("doc.create", {
      workspaceId,
      title: "Written from the renderer",
      markdown: "Body\n",
    });
    expect(await readFile(join(folder, "Written from the renderer.md"), "utf8")).toBe(
      `---\nid: ${doc.id}\n---\nBody\n`,
    );
    const plan = (
      await execute<{ entries: { id: string; title: string }[] }>("doc.listTree", { workspaceId })
    ).entries.find((e) => e.title === "Plan")!;
    await execute("doc.setProperties", { id: plan.id, set: { status: "done" } });
    expect(await readFile(join(folder, "Projects/Plan.md"), "utf8")).toBe(
      "---\nstatus: done\n---\nThe plan.\n",
    );
  });

  it("takes the text a window read from a file, and search finds it", async () => {
    const request = async <T>(method: string, input: unknown): Promise<T> => {
      const result = (await page.evaluate(
        ([method, input]) =>
          window.lydiePlatform.services!.request("lydie-backend", method as never, input as never),
        [method, input] as const,
      )) as Result<T>;
      if (!result.ok) throw new Error(`${method}: ${result.error.message}`);
      return result.value;
    };
    const home = (
      await execute<{ entries: { id: string; title: string }[] }>("doc.listTree", { workspaceId })
    ).entries.find((e) => e.title === "Home")!;
    // The bytes are made in the page: they cross to the main process as a Uint8Array.
    const added = (await page.evaluate(
      ([workspaceId, documentId]) =>
        window.lydiePlatform.services!.request("lydie-backend", "attachmentAdd", {
          input: {
            workspaceId,
            documentId,
            filename: "manual.pdf",
            contentType: "application/pdf",
            data: new TextEncoder().encode("not really a PDF"),
          },
        }),
      [workspaceId, home.id] as const,
    )) as Result<{ id: string; sha256: string }>;
    if (!added.ok) throw new Error(added.error.message);
    const file = added.value;

    const pending = await request<{ sha256: string; contentType: string; filename: string }[]>(
      "attachmentTextPending",
      {
        limit: 10,
      },
    );
    expect(pending).toEqual([
      { sha256: file.sha256, contentType: "application/pdf", filename: "manual.pdf" },
    ]);
    const length = await page.evaluate(async (sha256) => {
      const result = (await window.lydiePlatform.services!.request(
        "lydie-backend",
        "attachmentTextBytes",
        { sha256 },
      )) as { ok: boolean; value: Uint8Array | null };
      return result.ok && result.value instanceof Uint8Array ? result.value.byteLength : -1;
    }, file.sha256);
    expect(length).toBe(16);

    await request("attachmentTextPut", {
      record: {
        sha256: file.sha256,
        status: "ready",
        source: "text-layer",
        engine: "test",
        engineVersion: "1",
        pages: [
          { page: 1, text: "Mounting the radiator" },
          { page: 2, text: "Bleeding the valve" },
        ],
        error: null,
        updatedAt: new Date().toISOString(),
      },
    });
    expect(await request("attachmentTextPending", { limit: 10 })).toEqual([]);

    const { hits } = await execute<{
      hits: { id: string; title: string; attachment?: { filename: string; page: number } }[];
    }>("doc.search", { workspaceId, query: "bleeding" });
    expect(hits).toEqual([
      expect.objectContaining({
        id: home.id,
        title: "Home",
        attachment: { id: file.id, filename: "manual.pdf", page: 2 },
      }),
    ]);
    const text = await execute<{ status: string; pages: { page: number; text: string }[] }>(
      "attachment.getText",
      { id: file.id, fromPage: 2 },
    );
    expect(text).toMatchObject({
      status: "ready",
      pages: [{ page: 2, text: "Bleeding the valve" }],
    });
  });

  it("keeps the id when a file is renamed on disk", async () => {
    const before = (
      await execute<{ entries: { id: string; title: string }[] }>("doc.listTree", { workspaceId })
    ).entries.find((e) => e.title === "Home")!;
    await rename(join(folder, "Home.md"), join(folder, "Start.md"));
    const after = await poll(
      async () =>
        (await execute<{ document: { title: string } }>("doc.get", { id: before.id })).document
          .title,
      (title) => title === "Start",
    );
    expect(after).toBe("Start");
  });

  it("serves the vault over MCP when turned on", async () => {
    const status = (await page.evaluate(() =>
      window.lydiePlatform.services!.request("lydie-vault", "mcpSetEnabled", { enabled: true }),
    )) as { running: boolean; url: string; tokenPath: string };
    expect(status.running).toBe(true);
    expect(status.tokenPath.startsWith(join(base, "user-data"))).toBe(true);
    const token = (await readFile(status.tokenPath, "utf8")).trim();
    const client = new Client({ name: "e2e-agent", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(status.url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      const result = await client.callTool({
        name: "create_doc",
        arguments: { workspaceId, title: "From an agent", markdown: "Hi from MCP.\n" },
      });
      expect(result.isError).toBeFalsy();
      expect(await readFile(join(folder, "From an agent.md"), "utf8")).toContain("Hi from MCP.\n");
    } finally {
      await client.close();
    }
    const off = (await page.evaluate(() =>
      window.lydiePlatform.services!.request("lydie-vault", "mcpSetEnabled", { enabled: false }),
    )) as { running: boolean };
    expect(off.running).toBe(false);
  });
});
