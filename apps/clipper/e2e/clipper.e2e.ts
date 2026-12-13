// The built extension in Chromium: the bundled page reader on real pages, and the popup and
// settings pages loading as an extension. Run: `bun run test:e2e` (builds first). Clicking the
// toolbar button cannot be automated, so the popup is opened as a page here (its tab is then the
// extension's own, which it cannot clip).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright";
import type { BrowserContext } from "playwright";

import type { PageData } from "../src/page/extract.ts";

const dist = join(import.meta.dir, "..", "dist");
const pageScript = readFileSync(join(dist, "page.js"), "utf8");

const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
const PAGES: Record<string, string> = {
  "/article": `<!doctype html><html><head><title>A long read | Example</title>
    <meta property="og:site_name" content="Example"><meta name="author" content="Sam">
    </head><body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
    <article><h1>A long read</h1><p>${words}</p><p><img src="/pic.png" alt="Pic"></p>
    <p>Read <a href="/more">more</a>.</p></article><footer>© Example</footer></body></html>`,
  "/recipe": `<!doctype html><html><head><title>Dal</title>
    <script type="application/ld+json">${JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", name: "Cooks" },
        {
          "@type": "Recipe",
          name: "Weeknight dal",
          recipeIngredient: ["200 g lentils", "1 onion"],
          recipeInstructions: [{ "@type": "HowToStep", text: "Simmer." }],
          recipeYield: "4",
          totalTime: "PT40M",
        },
      ],
    })}</script></head><body><article><p>My grandmother… ${words}</p></article></body></html>`,
};

let server: ReturnType<typeof Bun.serve>;
let context: BrowserContext;
let profile: string;
let extensionId: string;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const html = PAGES[new URL(req.url).pathname];
      return html
        ? new Response(html, { headers: { "content-type": "text/html" } })
        : new Response("", { status: 404 });
    },
  });
  profile = mkdtempSync(join(tmpdir(), "lydie-clipper-"));
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  // An extension without a service worker: its id from the extensions page.
  const page = await context.newPage();
  await page.goto("chrome://extensions");
  extensionId = await page.evaluate(async () => {
    const manager = document.querySelector("extensions-manager");
    const items = manager?.shadowRoot
      ?.querySelector("extensions-item-list")
      ?.shadowRoot?.querySelectorAll("extensions-item");
    return items?.[0]?.id ?? "";
  });
  await page.close();
});

afterAll(async () => {
  await context?.close();
  server?.stop(true);
  rmSync(profile, { recursive: true, force: true });
});

async function read(path: string, select?: string): Promise<PageData> {
  const page = await context.newPage();
  await page.goto(`${server.url.origin}${path}`);
  if (select) {
    await page.evaluate((text) => {
      const p = [...document.querySelectorAll("p")].find((el) => el.textContent?.includes(text));
      const range = document.createRange();
      range.selectNodeContents(p!);
      getSelection()!.addRange(range);
    }, select);
  }
  await page.addScriptTag({ content: pageScript });
  const before = await page.evaluate(() => document.documentElement.outerHTML);
  const data = await page.evaluate(() =>
    (globalThis as unknown as { __lydieClip: () => PageData }).__lydieClip(),
  );
  // The reader leaves the page as it was.
  expect(await page.evaluate(() => document.documentElement.outerHTML)).toBe(before);
  await page.close();
  return data;
}

describe("the page reader", () => {
  test("an article: the body without the page around it, links made absolute", async () => {
    const data = await read("/article");
    expect(data.title).toBe("A long read");
    expect(data.site).toBe("Example");
    expect(data.author).toBe("Sam");
    expect(data.wordCount).toBeGreaterThan(250);
    expect(data.contentHtml).toContain(`src="${server.url.origin}/pic.png"`);
    expect(data.contentHtml).toContain(`href="${server.url.origin}/more"`);
    expect(data.contentHtml).not.toContain("© Example");
    expect(data.selectionHtml).toBe("");
  });

  test("a selection", async () => {
    const data = await read("/article", "Read");
    expect(data.selectionHtml).toContain("Read");
    expect(data.selectionHtml).not.toContain("word1 ");
  });

  test("a recipe's JSON-LD, out of its @graph", async () => {
    const data = await read("/recipe");
    const recipe = data.jsonLd.find((v) => (v as { "@type"?: string })["@type"] === "Recipe");
    expect(recipe).toMatchObject({ name: "Weeknight dal" });
  });
});

describe("the extension", () => {
  test("watches the colour scheme for its toolbar icon", async () => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    const watching = async () => worker.evaluate(() => chrome.offscreen.hasDocument());
    for (let i = 0; i < 50 && !(await watching()); i++) await Bun.sleep(100);
    expect(await watching()).toBe(true);
  });

  test("loads, and the popup asks to be connected", async () => {
    expect(extensionId).toMatch(/^[a-p]{32}$/);
    const errors: string[] = [];
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await page.getByText("Connect the clipper to Lydie").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the settings page refuses what is not a clipper key", async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.getByLabel("Clipper key").fill("lyd_not_a_key");
    await page.getByRole("button", { name: "Connect" }).first().click();
    await page.getByRole("alert").filter({ hasText: "not a clipper key" }).waitFor();
    await page.close();
  });

  test("connected, the popup reads its tab (here its own, which it cannot clip)", async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.evaluate(() =>
      chrome.storage.local.set({
        connection: { apiUrl: "https://api.lydie.co", workspaceId: "w", token: "t" },
      }),
    );
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await page.getByText("This page can’t be clipped").waitFor();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.getByText("Connected to api.lydie.co").waitFor();
    await page.close();
  });
});
