import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Page } from "playwright-core";

import { poll } from "./poll.ts";

const open = "[role=dialog], [role=alertdialog]";

let pictures = 0;

// For an afterEach in a file whose tests share one window: a dialog a failed test left open (or
// its backdrop still closing) would take every later test down with it. Takes a picture of what
// was left for the CI artifacts, then presses Escape until it is gone.
export async function closeDialogs(page: Page, name: string): Promise<void> {
  if (page.isClosed()) return;
  const dialogs = page.locator(open);
  const exiting = page.locator("[data-exiting]");
  if ((await dialogs.count()) === 0 && (await exiting.count()) === 0) return;
  pictures++;
  await page
    .screenshot({ path: join(tmpdir(), `lydie-desktop-${name}-left-open-${pictures}.png`) })
    .catch(() => {});
  console.warn(`[e2e] ${name}: left open: ${await describe(page)}`);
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
  if (left > 0) {
    console.warn(
      `[e2e] ${name}: ${left} dialog(s) or backdrop(s) still open: ${await describe(page)}`,
    );
  }
}

// What a dialog that will not go away is doing: whether React Aria has it entering or exiting,
// its CSS animations and transitions (a close waits for them to finish), and whether the page is
// visible and drawing frames, without which they never do.
function describe(page: Page): Promise<string> {
  return page
    .evaluate(async () => {
      const frames = await new Promise<number | string>((done) => {
        let count = 0;
        const start = performance.now();
        const tick = () => {
          count++;
          if (performance.now() - start < 500) requestAnimationFrame(tick);
          else done(count);
        };
        requestAnimationFrame(tick);
        setTimeout(() => done(`${count} (rAF stalled)`), 1500);
      });
      // A dialog's modal and backdrop, which React Aria animates, are its parent and grandparent.
      const found = new Set<HTMLElement>();
      for (const el of document.querySelectorAll<HTMLElement>(
        "[role=dialog], [role=alertdialog], [data-entering], [data-exiting]",
      )) {
        for (let at: HTMLElement | null = el, up = 0; at && at !== document.body && up < 3; up++) {
          found.add(at);
          at = at.parentElement;
        }
      }
      const elements = [...found].map((el) => {
        const style = getComputedStyle(el);
        const motion = el.getAnimations().map((a) => {
          const kind =
            a instanceof CSSTransition
              ? `transition ${a.transitionProperty}`
              : a instanceof CSSAnimation
                ? `animation ${a.animationName}`
                : "animation";
          return `${kind} ${a.playState} at ${Math.round(Number(a.currentTime ?? -1))}ms`;
        });
        return {
          el: [
            el.tagName.toLowerCase(),
            el.getAttribute("role") && `[role=${el.getAttribute("role")}]`,
            el.getAttribute("aria-label") && ` "${el.getAttribute("aria-label")}"`,
          ]
            .filter(Boolean)
            .join(""),
          entering: el.hasAttribute("data-entering"),
          exiting: el.hasAttribute("data-exiting"),
          opacity: style.opacity,
          pointerEvents: style.pointerEvents,
          motion,
        };
      });
      return JSON.stringify({
        visibility: document.visibilityState,
        focused: document.hasFocus(),
        framesIn500ms: frames,
        elements,
      });
    })
    .catch((error: unknown) => `(could not describe: ${String(error)})`);
}
