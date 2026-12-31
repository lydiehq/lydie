import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";

import { storageScenarios } from "@lydie/relay/testing/storage";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";

let browser: Browser;
let page: Page;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "relay-storage-page.ts")],
    target: "browser",
  });
  const script = await built.outputs[0]!.text();
  const html = '<!doctype html><script type="module" src="/page.js"></script>';
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: ({ url }) =>
      url.endsWith("/page.js")
        ? new Response(script, { headers: { "content-type": "text/javascript" } })
        : new Response(html, { headers: { "content-type": "text/html" } }),
  });
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.goto(server.url.href);
  await page.waitForFunction("typeof run === 'function'");
});

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

test.each(storageScenarios.map(({ name }, i) => [name, i] as const))(
  "IndexedDB: %s",
  async (_, i) => {
    expect(await page.evaluate(`run(${i})`)).toBeNull();
  },
);
