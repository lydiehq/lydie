// Saving to folders through native messaging, in Chromium: the popup's picker and the transport
// against a scripted host (fake-host.ts) registered in a temporary profile, as Lydie registers
// its relay. Chromium reads `<user data dir>/NativeMessagingHosts` when started with one. The
// relay and the app are tested in apps/desktop (clipper-server.test.ts, e2e/clipper.e2e.ts).
//
// The permission is optional in the shipped manifest and its prompt cannot be answered here, so
// this loads a copy whose manifest asks for it at install (and has a `key`, for a known id). The
// popup reads its own tab when opened as a page, so `chrome.tabs.query` is stubbed to a web page
// the extension may not script: the clip is then the tab's address (a bookmark).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";
import type { BrowserContext, Page } from "playwright";

import type { PageData } from "../src/page/extract.ts";

const dist = join(import.meta.dir, "..", "dist");
const HOST = "co.lydie.clipper";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
const ARTICLE = `<!doctype html><html><head><title>Greenhouse | Example</title></head><body>
  <article><h1>Greenhouse</h1><p>${words}</p>
  <img src="/fern.png" alt="A fern" width="800" height="600"><p>${words}</p></article></body></html>`;
let server: ReturnType<typeof Bun.serve>;

let base: string;
let context: BrowserContext;
let extensionId: string;
let hostDir: string;

function extensionKey() {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" });
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
  const id = hex.replace(/./g, (c) => String.fromCharCode(97 + Number.parseInt(c, 16)));
  return { key: der.toString("base64"), id };
}

const messages = (): Record<string, unknown>[] => {
  const path = join(hostDir, "messages.jsonl");
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
};

const setMode = (app: "running" | "stopped") =>
  writeFileSync(join(hostDir, "mode.json"), JSON.stringify({ app }));

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/fern.png"
        ? new Response(PNG, {
            headers: { "content-type": "image/png", "access-control-allow-origin": "*" },
          })
        : new Response(ARTICLE, { headers: { "content-type": "text/html" } }),
  });
  base = mkdtempSync(join(tmpdir(), "lydie-clipper-native-"));
  const extension = join(base, "extension");
  cpSync(dist, extension, { recursive: true });
  const manifestPath = join(extension, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const { key, id } = extensionKey();
  extensionId = id;
  manifest.key = key;
  manifest.permissions = [...manifest.permissions, ...manifest.optional_permissions];
  delete manifest.optional_permissions;
  writeFileSync(manifestPath, JSON.stringify(manifest));

  hostDir = join(base, "host");
  mkdirSync(hostDir);
  cpSync(join(import.meta.dir, "fake-host.ts"), join(hostDir, "fake-host.ts"));
  const launcher = join(hostDir, "host.sh");
  writeFileSync(
    launcher,
    `#!/bin/sh\nexec "${process.execPath}" "${join(hostDir, "fake-host.ts")}" "$@"\n`,
  );
  chmodSync(launcher, 0o755);

  const profile = join(base, "profile");
  mkdirSync(join(profile, "NativeMessagingHosts"), { recursive: true });
  writeFileSync(
    join(profile, "NativeMessagingHosts", `${HOST}.json`),
    JSON.stringify({
      name: HOST,
      description: "test",
      path: launcher,
      type: "stdio",
      allowed_origins: [`chrome-extension://${id}/`],
    }),
  );
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
});

afterAll(async () => {
  await context?.close();
  server?.stop(true);
  rmSync(base, { recursive: true, force: true });
});

beforeEach(async () => {
  rmSync(join(hostDir, "messages.jsonl"), { force: true });
  setMode("running");
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/options.html`);
  await page.evaluate(async () => {
    await chrome.storage.local.clear();
    // The last test's save of the same tab.
    await chrome.storage.session.clear();
  });
  await page.close();
});

async function openPopup(connected = false): Promise<Page> {
  const page = await context.newPage();
  if (connected) {
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.evaluate(() =>
      chrome.storage.local.set({
        connection: { apiUrl: "https://api.lydie.co", workspaceId: "w", token: "t" },
      }),
    );
  }
  await page.addInitScript(() => {
    chrome.tabs.query = (async () => [
      { id: 987_654, url: "https://example.com/a-read", title: "A read" },
    ]) as unknown as typeof chrome.tabs.query;
  });
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}

describe("folders through Lydie", () => {
  test("without a cloud connection, the folders are where it saves", async () => {
    const page = await openPopup();
    const picker = page.getByRole("button", { name: /Save to$/ });
    await picker.waitFor();
    // The app's open folder first.
    expect(await picker.textContent()).toContain("Notes");
    await picker.click();
    await page.getByRole("option", { name: /Work/ }).click();
    await page.getByRole("button", { name: "Save to inbox" }).click();
    await page.getByText("Saved to Inbox in Work").waitFor();

    const capture = messages().find((m) => m.type === "capture");
    expect(capture).toMatchObject({
      folderId: "f2",
      capture: {
        title: "A read",
        url: "https://example.com/a-read",
        markdown: "[https://example.com/a-read](https://example.com/a-read)\n",
        type: "bookmark",
      },
    });
    // The browser started the host for this extension.
    expect(messages()[0]).toEqual({ args: [`chrome-extension://${extensionId}/`] });

    await page.getByRole("button", { name: "Open in Lydie" }).click();
    for (let i = 0; i < 50 && !messages().some((m) => m.type === "show"); i++) await Bun.sleep(50);
    expect(messages().find((m) => m.type === "show")).toMatchObject({ folderId: "f2" });
  });

  test("the last place is remembered, next to the cloud workspace", async () => {
    const first = await openPopup(true);
    const picker = first.getByRole("button", { name: /Save to$/ });
    await picker.waitFor();
    expect(await picker.textContent()).toContain("Cloud workspace");
    await picker.click();
    await first.getByRole("option", { name: /Notes/ }).click();
    await first.close();

    const again = await openPopup(true);
    const remembered = again.getByRole("button", { name: /Save to$/ });
    await remembered.waitFor();
    expect(await remembered.textContent()).toContain("Notes");
    await again.close();
  });

  test("Lydie not running: its folders still show, and saving starts it", async () => {
    setMode("stopped");
    const page = await openPopup();
    await page.getByText("Lydie isn’t open. It starts in the background to save this.").waitFor();
    // Opening the popup did not start it.
    expect(messages().some((m) => m.type === "launch")).toBe(false);
    await page.getByRole("button", { name: "Save to inbox" }).click();
    await page.getByText("Saved to Inbox in Notes").waitFor();
    const types = messages().flatMap((m) => (typeof m.type === "string" ? [m.type] : []));
    expect(types.slice(types.indexOf("launch"))).toEqual(["launch", "hello", "capture"]);
  });

  test("a clip's images are stored in the folder, and the page names them", async () => {
    const reader = await context.newPage();
    await reader.goto(`${server.url.origin}/article`);
    await reader.addScriptTag({ content: readFileSync(join(dist, "page.js"), "utf8") });
    const data = await reader.evaluate(() =>
      (globalThis as unknown as { __lydieClip: () => PageData }).__lydieClip(),
    );
    await reader.close();

    const page = await context.newPage();
    await page.addInitScript(
      ([data, url]) => {
        chrome.tabs.query = (async () => [{ id: 1, url, title: "Greenhouse" }]) as never;
        chrome.scripting.executeScript = (async (injection: { files?: string[] }) =>
          injection.files ? [] : [{ result: data }]) as never;
      },
      [data, `${server.url.origin}/article`] as const,
    );
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await page.getByRole("button", { name: "Save to inbox" }).click();
    await page.getByText("Saved to Inbox in Notes").waitFor();

    const sha256 = createHash("sha256").update(PNG).digest("hex");
    expect(messages().filter((m) => m.type === "upload")).toEqual([
      {
        id: expect.any(Number),
        type: "upload",
        folderId: "f1",
        contentType: "image/png",
        sha256,
        base64: PNG.toString("base64"),
      },
    ]);
    const capture = messages().find((m) => m.type === "capture") as {
      capture: { markdown: string; attachments: unknown[] };
    };
    expect(capture.capture.markdown).toContain("![[fern.png]]");
    expect(capture.capture.attachments).toEqual([
      { filename: "fern.png", contentType: "image/png", size: PNG.length, sha256 },
    ]);
  });
});
