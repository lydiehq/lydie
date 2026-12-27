// Copy as Markdown without a connection, in the built popup. The popup opened as a page is its own
// active tab, so the tab it reads is stubbed with what the real reader returns for a served page.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";
import type { BrowserContext, Page } from "playwright";

import type { PageData } from "../src/page/extract.ts";

const dist = join(import.meta.dir, "..", "dist");
const pageScript = readFileSync(join(dist, "page.js"), "utf8");

const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
const ARTICLE = `<!doctype html><html><head><title>Rust: the good parts | Example</title>
  <meta property="og:site_name" content="Example"><meta name="author" content="Sam">
  <meta property="article:published_time" content="2026-11-03T10:00:00Z">
  </head><body><article><h1>Rust: the good parts</h1><p>${words}</p></article></body></html>`;

let server: ReturnType<typeof Bun.serve>;
let context: BrowserContext;
let profile: string;
let extensionId: string;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch: () => new Response(ARTICLE, { headers: { "content-type": "text/html" } }),
  });
  profile = mkdtempSync(join(tmpdir(), "lydie-clipper-copy-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  const page = await context.newPage();
  await page.goto("chrome://extensions");
  extensionId = await page.evaluate(() => {
    const manager = document.querySelector("extensions-manager");
    const items = manager?.shadowRoot
      ?.querySelector("extensions-item-list")
      ?.shadowRoot?.querySelectorAll("extensions-item");
    return items?.[0]?.id ?? "";
  });
  await page.close();
  await context.grantPermissions(["clipboard-read"]);
});

afterAll(async () => {
  await context?.close();
  server?.stop(true);
  rmSync(profile, { recursive: true, force: true });
});

async function readArticle(): Promise<PageData> {
  const page = await context.newPage();
  await page.goto(`${server.url.origin}/post`);
  await page.addScriptTag({ content: pageScript });
  const data = await page.evaluate(() =>
    (globalThis as unknown as { __lydieClip: () => PageData }).__lydieClip(),
  );
  await page.close();
  return data;
}

async function popupOn(data: PageData): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(
    ([data, url]) => {
      chrome.tabs.query = (async () => [{ id: 1, url, title: "Tab" }]) as never;
      chrome.scripting.executeScript = (async (injection: { files?: string[] }) =>
        injection.files ? [] : [{ result: data }]) as never;
    },
    [data, `${server.url.origin}/post`] as const,
  );
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return page;
}

describe("copy as Markdown, not connected", () => {
  test("the popup reads the page and copies it, with properties, as Markdown", async () => {
    const page = await popupOn(await readArticle());
    await page.getByRole("heading", { name: "Copy this page" }).waitFor();
    await page.getByRole("button", { name: "Sign in to Lydie" }).waitFor();
    await page.getByRole("button", { name: "Use with the Lydie app" }).waitFor();
    await page.getByLabel("Title").fill("Rust: the good parts, edited");
    await page.getByRole("button", { name: "Copy as Markdown" }).click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    const today = await page.evaluate(() => new Date().toLocaleDateString("sv"));
    expect(text).toStartWith(
      [
        "---",
        `Link: ${server.url.origin}/post`,
        "Type: article",
        "Site: Example",
        "Author: Sam",
        "Published: 2026-11-03",
        `Captured: ${today}`,
        "---",
        "# Rust: the good parts, edited",
        "",
        "word0 word1",
      ].join("\n"),
    );
    // "Copied" goes back.
    await page.getByRole("button", { name: "Copy as Markdown" }).waitFor();
    await page.close();
  });

  test("Mod+Shift+C copies; Mod+C in the title copies only the selection", async () => {
    const page = await popupOn(await readArticle());
    const title = page.getByLabel("Title");
    await title.waitFor();
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await title.selectText();
    await page.keyboard.press("ControlOrMeta+c");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Rust: the good parts");
    await page.keyboard.press("ControlOrMeta+Shift+c");
    await page.getByRole("button", { name: "Copied" }).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toStartWith("---\n");
    await page.close();
  });
});
