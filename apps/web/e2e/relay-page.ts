import type { BrowserContext, Page } from "playwright";

import { activeEditor, activeTitle, newProfile, openApp, until } from "./helpers.ts";

// A browser of its own for `user`, with the page `doc` open over the relay. `tokenUrl`: where the
// tokens come from for a relay that asks who connects.
export async function openShared(
  appUrl: string,
  relayUrl: string,
  user: string,
  doc: string,
  tokenUrl?: string,
): Promise<{ context: BrowserContext; page: Page }> {
  // The policy the app is served with names no relay.
  const context = await newProfile({ bypassCSP: true });
  const params = new URLSearchParams({ relay: `${relayUrl}?user=${user}` });
  if (tokenUrl) params.set("relayToken", tokenUrl);
  const page = await openApp(context, `${appUrl}?${params}`);
  await page.waitForFunction(() => "__lydie" in window);
  await page.evaluate(async (id) => {
    const { host } = (window as any).__lydie;
    const { workspaceId } = host.app.workspace;
    await host.backend.ops.doc.create({ id, workspaceId, title: "Shared" });
    host.app.openDoc(id);
  }, doc);
  await until(async () => (await activeTitle(page).inputValue()) === "Shared", 30_000, "the page");
  await activeEditor(page).waitFor();
  return { context, page };
}

// Puts the caret in the page's first line.
export async function enter(page: Page) {
  const editor = activeEditor(page);
  await editor.locator("p").first().click();
  await until(() => editor.evaluate((el) => el.contains(document.activeElement)), 5000, "focus");
}

// Presses a key that moves the caret. The browser tells the editor of it a moment later, and a key
// that comes before that works from the old place.
export async function move(page: Page, key: string) {
  await page.keyboard.press(key);
  await until(
    () =>
      activeEditor(page).evaluate((el) => {
        const dom = el.closest(".ProseMirror") ?? el.querySelector(".ProseMirror");
        const { state, view } = (dom as any).editor;
        const { focusNode, focusOffset } = document.getSelection()!;
        return view.posAtDOM(focusNode, focusOffset) === state.selection.head;
      }),
    5000,
    "the caret",
  );
}

export const paragraph = (page: Page, text: string) =>
  activeEditor(page).locator("p").filter({ hasText: text });
export const caret = (page: Page, name: string) =>
  activeEditor(page).locator(".collaboration-carets__label").filter({ hasText: name });

// The page's lines, without the name flags of other people's carets.
export const lines = (page: Page) =>
  activeEditor(page).evaluate((editor) => {
    const copy = editor.cloneNode(true) as HTMLElement;
    for (const flag of copy.querySelectorAll(".collaboration-carets__caret")) flag.remove();
    return [...copy.querySelectorAll("p")].map((p) => p.textContent?.replaceAll("\u2060", ""));
  });

export const isEditable = (page: Page) =>
  activeEditor(page).evaluate((el) => {
    const editor = el.closest(".ProseMirror") ?? el.querySelector(".ProseMirror");
    return (editor as HTMLElement).isContentEditable;
  });
