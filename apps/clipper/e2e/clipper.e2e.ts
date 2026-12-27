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
  "/components": `<!doctype html><html><head><title>Docs</title></head><body><main><article>
    <h1>Array map</h1><p>${words}</p><h2>Syntax</h2>
    <code-example class="brush: js"></code-example>
    <titled-note><span slot="title">Note</span><p>Slotted body text.</p></titled-note>
    </article></main><script>
    customElements.define("code-example", class extends HTMLElement {
      connectedCallback() {
        this.attachShadow({ mode: "open" }).innerHTML =
          '<div class="example-header"><span>js</span><button>Copy</button></div>' +
          '<pre class="brush: js notranslate"><code>map(callbackFn)\\nmap(callbackFn, thisArg)</code></pre>';
      }
    });
    customElements.define("titled-note", class extends HTMLElement {
      connectedCallback() {
        this.attachShadow({ mode: "open" }).innerHTML =
          '<section><h3><slot name="title"></slot></h3><slot></slot></section>';
      }
    });
    </script></body></html>`,
  "/media": `<!doctype html><html><head><title>Photos</title></head><body><article>
    <h1>Photos</h1><p>${words}</p>
    <p><img src="/thumb-250.jpg" srcset="/thumb-500.jpg 2x" width="250" alt="Thumb"></p>
    <picture><source srcset="/p-800.webp 800w, /p-1600.webp 1600w, /p-3200.webp 3200w" type="image/webp">
      <img src="/p-400.jpg" alt="Picture"></picture>
    <p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="/photo.jpg?utm_source=feed" alt="Lazy"></p>
    <div class="highlight highlight-source-shell"><pre><span>npm</span> install defuddle</pre></div>
    <pre><code class="hljs language-python">print("hi")</code></pre>
    </article></body></html>`,
  "/teaser": `<!doctype html><html><head><title>A scoop</title>
    <script type="application/ld+json">${JSON.stringify({
      "@type": "NewsArticle",
      headline: "A scoop",
      isAccessibleForFree: false,
      hasPart: { "@type": "WebPageElement", isAccessibleForFree: false, cssSelector: ".paid" },
    })}</script></head><body><article><h1>A scoop</h1><p>${words}</p>
    <div class="paid"></div><p>Subscribe to continue reading.</p></article></body></html>`,
  "/trusted-types": `<!doctype html><html><head><title>Strict</title></head><body>
    <article><h1>Strict</h1><p>${words}</p><p><a href="#top">Top</a></p></article></body></html>`,
};

// A Lydie core's OAuth endpoints, enough for "Connect to Lydie": the consent "page" approves at
// once, so the browser's sign-in window opens and closes by itself.
const oauthLog: string[] = [];
const codes = new Map<string, string>();
async function fakeLydie(req: Request): Promise<Response | null> {
  const url = new URL(req.url);
  const origin = url.origin;
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });
  switch (url.pathname) {
    case "/.well-known/oauth-authorization-server":
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        revocation_endpoint: `${origin}/oauth/revoke`,
      });
    case "/oauth/register": {
      const body = (await req.json()) as { redirect_uris: string[]; client_name: string };
      oauthLog.push(`register ${body.client_name} ${body.redirect_uris.join(" ")}`);
      return json({ client_id: "lyd_client_e2e" }, 201);
    }
    case "/oauth/authorize": {
      const q = url.searchParams;
      oauthLog.push(`authorize ${q.get("scope")}`);
      codes.set("code1", q.get("code_challenge")!);
      const back = new URL(q.get("redirect_uri")!);
      back.searchParams.set("code", "code1");
      back.searchParams.set("state", q.get("state")!);
      back.searchParams.set("iss", origin);
      return Response.redirect(back.toString(), 302);
    }
    case "/oauth/token": {
      const p = new URLSearchParams(await req.text());
      const digest = new Bun.CryptoHasher("sha256")
        .update(p.get("code_verifier") ?? "")
        .digest("base64url");
      if (codes.get(p.get("code") ?? "") !== digest) return json({ error: "invalid_grant" }, 400);
      oauthLog.push("token");
      return json({
        access_token: "at1",
        refresh_token: "rt1",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "inbox:write",
        workspace: { id: "ws1", name: "Studio", url: "http://localhost/w/studio" },
      });
    }
    case "/oauth/revoke":
      oauthLog.push("revoke");
      return new Response(null, { status: 200, headers: cors });
    default:
      return null;
  }
}

let server: ReturnType<typeof Bun.serve>;
let context: BrowserContext;
let profile: string;
let extensionId: string;

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const oauth = await fakeLydie(req);
      if (oauth) return oauth;
      const html = PAGES[path];
      const headers: Record<string, string> = { "content-type": "text/html" };
      if (path === "/trusted-types") {
        headers["content-security-policy"] = "require-trusted-types-for 'script'";
      }
      return html ? new Response(html, { headers }) : new Response("", { status: 404 });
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

async function read(path: string, select?: string, tag = "p"): Promise<PageData> {
  const page = await context.newPage();
  await page.goto(`${server.url.origin}${path}`);
  if (select) {
    await page.evaluate(
      ([text, tag]) => {
        const el = [...document.querySelectorAll(tag!)].find((e) => e.textContent?.includes(text!));
        const range = document.createRange();
        range.selectNodeContents(el!);
        getSelection()!.addRange(range);
      },
      [select, tag],
    );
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

  test("a selection inside a code block stays code", async () => {
    const data = await read("/media", "install", "pre");
    expect(data.selectionHtml).toBe(
      '<pre><code class="language-shell">npm install defuddle</code></pre>',
    );
  });

  test("web components: open shadow roots are read, slots filled", async () => {
    const data = await read("/components");
    expect(data.contentHtml).toContain("map(callbackFn)\nmap(callbackFn, thisArg)");
    expect(data.contentHtml).toContain('class="language-js"');
    expect(data.contentHtml).toContain("Slotted body text.");
    expect(data.contentHtml).not.toContain("Copy");
  });

  test("images: the best of srcset and <picture>, lazy sources, no tracking", async () => {
    const data = await read("/media");
    const origin = server.url.origin;
    expect(data.contentHtml).toContain(`src="${origin}/thumb-500.jpg"`);
    expect(data.contentHtml).toContain(`src="${origin}/p-1600.webp"`);
    expect(data.contentHtml).toContain(`src="${origin}/photo.jpg"`);
    expect(data.contentHtml).not.toContain("data:image");
    expect(data.contentHtml).not.toContain("srcset");
  });

  test("code blocks keep their language", async () => {
    const data = await read("/media");
    expect(data.contentHtml).toContain(
      '<code data-lang="shell" class="language-shell">npm install defuddle</code>',
    );
    expect(data.contentHtml).toContain('class="language-python"');
  });

  test("a teaser is flagged as only part of the article", async () => {
    const teaser = await read("/teaser");
    expect(teaser.partial).toBe(true);
    expect(teaser.contentHtml).toContain("word299");
    expect(teaser.contentHtml).not.toContain("continue reading");
    expect((await read("/article")).partial).toBe(false);
  });

  test("a page that enforces Trusted Types is still read", async () => {
    const page = await context.newPage();
    await page.goto(`${server.url.origin}/trusted-types`);
    const enforced = await page.evaluate(() => {
      try {
        document.createElement("div").innerHTML = "<b>x</b>";
        return false;
      } catch {
        return true;
      }
    });
    expect(enforced).toBe(true);
    // In the page's own world, where its Trusted Types policy applies (the extension's is exempt).
    const data = (await page.evaluate(`${pageScript}; globalThis.__lydieClip()`)) as PageData;
    await page.close();
    expect(data.title).toBe("Strict");
    expect(data.contentHtml).toContain("word299");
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

  test("loads, and the popup offers both ways to save", async () => {
    expect(extensionId).toMatch(/^[a-p]{32}$/);
    const errors: string[] = [];
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    await page.getByRole("button", { name: "Sign in to Lydie" }).waitFor();
    await page.getByRole("button", { name: "Use with the Lydie app" }).waitFor();
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the settings page refuses what is not a clipper key", async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    await page.getByRole("button", { name: "Other ways to connect" }).click();
    await page.getByLabel("Clipper key").fill("lyd_not_a_key");
    await page.getByRole("button", { name: "Connect with the key" }).click();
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
    // The first version's key, kept as a connection.
    await page.getByText("Lydie Cloud · clipper key").waitFor();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Connect to Lydie" }).waitFor();
    await page.close();
  });

  test("Connect to Lydie: the browser's sign-in window, then the workspace it names", async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const reply = await page.evaluate(
      (apiUrl) => chrome.runtime.sendMessage({ type: "lydie-clipper/connect", apiUrl }),
      server.url.origin,
    );
    expect(reply).toEqual({ ok: true, workspace: "Studio" });
    expect(oauthLog).toEqual([
      `register Lydie Clipper https://${extensionId}.chromiumapp.org/`,
      "authorize inbox:write",
      "token",
    ]);
    await page.getByText("Studio").waitFor();
    await page.getByRole("button", { name: "Connect another workspace" }).waitFor();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Connect to Lydie" }).waitFor();
    expect(oauthLog.at(-1)).toBe("revoke");
    await page.close();
  });
});
