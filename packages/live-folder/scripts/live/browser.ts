// The web app in a headless browser: LIVE_WEB is a build of it with VITE_LYDIE_API_URL=/__core
// (apps/web `build:e2e:settings`), served here with the core behind the same origin.
import { join } from "node:path";

import { chromium } from "playwright";
import type { Browser, Locator, Page } from "playwright";

import { API, PASSWORD } from "./core.ts";
import type { User } from "./core.ts";

const DIST = process.env.LIVE_WEB ?? join(import.meta.dir, "../../../../apps/web/.e2e/settings");
const ORIGIN = process.env.LYDIE_WEB_ORIGIN ?? "http://localhost:3000";

function serve() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/__core/")) {
        const headers = new Headers(request.headers);
        headers.set("origin", ORIGIN);
        headers.delete("host");
        headers.delete("referer");
        const hasBody = request.method !== "GET" && request.method !== "HEAD";
        const answer = await fetch(API + url.pathname.slice("/__core".length) + url.search, {
          method: request.method,
          headers,
          body: hasBody ? await request.arrayBuffer() : null,
          redirect: "manual",
        });
        const out = new Headers(answer.headers);
        out.delete("content-encoding");
        out.delete("content-length");
        return new Response(await answer.arrayBuffer(), { status: answer.status, headers: out });
      }
      const file = Bun.file(join(DIST, url.pathname));
      if (url.pathname !== "/" && (await file.exists())) return new Response(file);
      const headers = { "content-type": "text/html" };
      return new Response(Bun.file(join(DIST, "index.html")), { headers });
    },
  });
}

export class WebEditor {
  private at: string | null = null;

  private constructor(
    private readonly server: ReturnType<typeof serve>,
    private readonly browser: Browser,
    readonly page: Page,
    private readonly slug: string,
  ) {}

  static async open(user: User, slug: string): Promise<WebEditor> {
    const server = serve();
    const browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${server.url}`);
    await page.getByTestId("app-shell").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page.getByRole("button", { name: "Sign in…" }).click();
    const dialog = page.getByRole("dialog", { name: /Sign in|Create an account/ });
    await dialog.getByLabel("Email").fill(user.email);
    await dialog.getByLabel("Password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Sign in" }).click();
    await page.getByTestId("sync-status").waitFor({ timeout: 60_000 });
    return new WebEditor(server, browser, page, slug);
  }

  get editor(): Locator {
    return this.page.locator("[data-testid=tab-view][data-focused] [data-doc-content]");
  }

  // Opens a page, and waits for its text.
  async show(id: string, text: string): Promise<void> {
    if (this.at !== id) {
      await this.page.goto(`${this.server.url}w/${this.slug}/d/${id}`);
      this.at = id;
    }
    await this.editor.getByText(text).first().waitFor({ timeout: 30_000 });
  }

  // Types at the end of the paragraph that has `marker`.
  async type(marker: string, text: string, delay = 15): Promise<void> {
    await this.editor.locator("p").filter({ hasText: marker }).first().click();
    await this.page.keyboard.press("End");
    await this.page.keyboard.type(text, { delay });
  }

  async close(): Promise<void> {
    await this.browser.close();
    void this.server.stop(true);
  }
}
