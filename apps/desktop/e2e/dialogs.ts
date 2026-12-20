import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ElectronApplication, Page } from "playwright-core";

import { poll } from "./poll.ts";

const open = "[role=dialog], [role=alertdialog]";

// For an afterEach in a file whose tests share one window: a dialog a failed test left open (or
// its backdrop still closing) would take every later test down with it. Takes a picture of what
// was left for the CI artifacts, then presses Escape until it is gone.
export async function closeDialogs(
  page: Page,
  name: string,
  app?: ElectronApplication,
): Promise<void> {
  if (page.isClosed()) return;
  const dialogs = page.locator(open);
  const exiting = page.locator("[data-exiting]");
  if ((await dialogs.count()) === 0 && (await exiting.count()) === 0) return;
  await page
    .screenshot({ path: join(tmpdir(), `lydie-desktop-${name}-left-open.png`) })
    .catch(() => {});
  if ((await exiting.count()) > 0) await reportExiting(page, name, app);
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

// Records, from now on, what can leave a closing dialog mounted: a transition cancelled midway, or
// an overlay element replaced while it fades. `reportExiting` prints the record.
export async function watchDialogs(page: Page): Promise<void> {
  await page.evaluate(() => {
    const log: unknown[] = [];
    (window as unknown as { __dialogLog: unknown[] }).__dialogLog = log;
    const start = performance.now();
    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.hasAttribute("data-exiting") ? "[exiting]" : ""}${el.hasAttribute("data-entering") ? "[entering]" : ""} ${(el.getAttribute("class") ?? "").slice(0, 60)}`;
    const push = (entry: Record<string, unknown>) => {
      log.push({ at: Math.round(performance.now() - start), ...entry });
      if (log.length > 60) log.shift();
    };
    // The overlay and the modal: React Aria's elements around a dialog.
    const holdsDialog = (node: unknown): node is Element =>
      node instanceof Element &&
      node.matches("[data-rac]") &&
      !!node.querySelector(":scope [role=dialog]");
    const hasDialog = (node: Node): node is Element =>
      node instanceof Element &&
      (node.matches("[role=dialog]") || !!node.querySelector("[role=dialog]"));
    for (const type of ["transitionrun", "transitionend", "transitioncancel"]) {
      document.addEventListener(
        type,
        (event) => {
          if (!holdsDialog(event.target)) return;
          const property = (event as TransitionEvent).propertyName;
          push({ type, property, target: describe(event.target) });
        },
        true,
      );
    }
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes)
          if (hasDialog(node)) push({ type: "added", target: describe(node) });
        for (const node of record.removedNodes)
          if (hasDialog(node)) push({ type: "removed", target: describe(node) });
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

// A closing dialog stays mounted until React Aria sees its exit transitions finish (LYD-680). When
// one never does, say why: whether the page gets frames at all, and what its transitions are doing.
async function reportExiting(page: Page, name: string, app?: ElectronApplication) {
  const sample = () =>
    page.evaluate(
      () =>
        new Promise<{ timeline: number | null; frame: boolean }>((resolve) => {
          const timeline = document.timeline.currentTime;
          const done = (frame: boolean) =>
            resolve({ timeline: timeline === null ? null : Number(timeline), frame });
          const timer = setTimeout(() => done(false), 1000);
          requestAnimationFrame(() => {
            clearTimeout(timer);
            done(true);
          });
        }),
    );
  const report = await page
    .evaluate(() => ({
      visibility: document.visibilityState,
      focused: document.hasFocus(),
      reduceMotion: document.documentElement.hasAttribute("data-reduce-motion"),
      log: (window as unknown as { __dialogLog?: unknown[] }).__dialogLog ?? null,
      exiting: [...document.querySelectorAll<HTMLElement>("[data-exiting]")].map((el) => {
        const style = getComputedStyle(el);
        return {
          element: `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""}`,
          opacity: style.opacity,
          transition: `${style.transitionProperty} ${style.transitionDuration}`,
          animations: el.getAnimations({ subtree: true }).map((a) => ({
            kind: a.constructor.name,
            property: "transitionProperty" in a ? (a as CSSTransition).transitionProperty : null,
            playState: a.playState,
            currentTime: a.currentTime === null ? null : Number(a.currentTime),
          })),
        };
      }),
    }))
    .catch((error: unknown) => ({ error: String(error) }));
  const first = await sample().catch(() => null);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const second = await sample().catch(() => null);
  const windows = await app
    ?.evaluate(({ BrowserWindow, screen }) => ({
      displays: screen.getAllDisplays().map((d) => d.bounds),
      windows: BrowserWindow.getAllWindows().map((w) => ({
        visible: w.isVisible(),
        minimized: w.isMinimized(),
        focused: w.isFocused(),
        bounds: w.getBounds(),
        throttled: w.webContents.getBackgroundThrottling(),
      })),
    }))
    .catch((error: unknown) => ({ error: String(error) }));
  console.warn(
    `[e2e] ${name}: a dialog is stuck closing ${JSON.stringify({ ...report, frames: [first, second], ...windows })}`,
  );
}
