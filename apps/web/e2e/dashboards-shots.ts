// Seeds the four dashboards of `scripts/seed/dashboards.ts` into a fresh browser profile on the dev
// server (`bun run dev`, which exposes the host as `window.__lydie`) and takes a picture of each.
//
//   bun e2e/dashboards-shots.ts [url] [out dir]      default http://localhost:3000/ and /tmp
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:3000/";
const out = process.argv[3] ?? "/tmp";
const seedModule = resolve(import.meta.dir, "../../../scripts/seed/dashboards.ts");

const dir = mkdtempSync(join(tmpdir(), "lydie-dashboards-"));
const context = await chromium.launchPersistentContext(dir, {
  viewport: { width: 1480, height: 1000 },
  deviceScaleFactor: 2,
});
try {
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("pageerror:", error.message));
  await page.goto(url);
  await page.getByTestId("app-shell").waitFor({ timeout: 60_000 });
  // Pictures of the product as people will have it: no development-only sidebar items.
  await page.addStyleTag({ content: '[data-testid="beta-notice"] { display: none !important; }' });
  await page.evaluate(() => {
    for (const el of document.querySelectorAll("a, button"))
      if (el.textContent?.trim() === "Playground") (el as HTMLElement).style.display = "none";
  });
  const ids = await page.evaluate(async (module) => {
    const { host } = (window as any).__lydie;
    const { seedDashboards } = await import(/* @vite-ignore */ `/@fs${module}`);
    const workspaceId = host.app.workspace.workspaceId;
    const result = await host.backend.transaction(
      "Seed dashboards",
      (ops: unknown) => seedDashboards(ops, { workspaceId }),
      { history: false },
    );
    return result.dashboards as Record<string, string>;
  }, seedModule);
  console.log(ids);
  for (const [title, id] of Object.entries(ids)) {
    await page.evaluate((docId) => (window as any).__lydie.host.app.openDoc(docId), id);
    await page.locator("[data-testid=tab-view][data-focused] [data-doc-content]").waitFor();
    // Charts load, draw in and settle.
    await page.waitForTimeout(3500);
    const name = `dashboard-${title.toLowerCase().replace(/\W+/g, "-")}`;
    await page.screenshot({ path: join(out, `${name}.png`) });
    // The whole page: the window as tall as the page's content.
    const height = await page.evaluate(() => {
      const el = document.querySelector("[data-testid=tab-view][data-focused] [data-doc-content]");
      return el ? el.getBoundingClientRect().bottom + 120 : 2400;
    });
    await page.setViewportSize({ width: 1480, height: Math.ceil(Math.min(height, 6000)) });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(out, `${name}-full.png`) });
    await page.setViewportSize({ width: 1480, height: 1000 });
    console.log("wrote", name);
  }
} finally {
  await context.close();
  rmSync(dir, { recursive: true, force: true });
}
