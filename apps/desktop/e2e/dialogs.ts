import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Page } from "playwright-core";

import { poll } from "./poll.ts";

const open = "[role=dialog], [role=alertdialog]";

// For an afterEach in a file whose tests share one window: a dialog a failed test left open (or
// its backdrop still closing) would take every later test down with it. Takes a picture of what
// was left for the CI artifacts, then presses Escape until it is gone.
export async function closeDialogs(page: Page, name: string): Promise<void> {
  if (page.isClosed()) return;
  const dialogs = page.locator(open);
  const exiting = page.locator("[data-exiting]");
  if ((await dialogs.count()) === 0 && (await exiting.count()) === 0) return;
  await page
    .screenshot({ path: join(tmpdir(), `lydie-desktop-${name}-left-open.png`) })
    .catch(() => {});
  for (let i = 0; i < 5 && (await dialogs.count()) > 0; i++) {
    const before = await dialogs.count();
    await page.keyboard.press("Escape");
    await poll(
      () => dialogs.count(),
      (count) => count < before,
      2000,
    );
  }
  const left = await poll(
    async () => (await dialogs.count()) + (await exiting.count()),
    (count) => count === 0,
    2000,
  );
  if (left > 0) console.warn(`[e2e] ${name}: ${left} dialog(s) or backdrop(s) still open`);
}
