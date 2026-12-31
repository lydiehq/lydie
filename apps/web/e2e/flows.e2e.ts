// Main flows of the web app in a real browser, so restyling cannot silently break behaviour.
// Elements are found by role, label or test id only. Run: `bun run test:e2e` (builds first).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { BrowserContext, Page } from "playwright";

import {
  activeEditor,
  activeTitle,
  browserType,
  createDoc,
  MOD,
  newProfile,
  openApp,
  screenshot,
  startServer,
  tabs,
  tree,
  treeItem,
  until,
  untilSaved,
  watchErrors,
} from "./helpers.ts";
import type { Server } from "./helpers.ts";

let server: Server;
let context: BrowserContext;
let page: Page;
let errors: string[];

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(async () => {
  context = await newProfile();
  page = await openApp(context, server.url);
  errors = watchErrors(page);
});

afterEach(async () => {
  await context?.close();
  expect(errors).toEqual([]);
});

async function blur() {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function undo() {
  await blur();
  await page.keyboard.press(`${MOD}+z`);
}

async function redo() {
  await blur();
  await page.keyboard.press(`${MOD}+Shift+z`);
}

// Writes the debounced layout now, so a reload finds it.
async function flushLayout() {
  await page.evaluate(() => (window as any).__lydie.host.layout.flush());
}

async function reload() {
  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
}

describe("documents", () => {
  test("first run opens the Getting started page", async () => {
    await treeItem(page, "Getting started").waitFor();
    await expect(activeTitle(page).inputValue()).resolves.toBe("Getting started");
    await activeEditor(page).getByText("Links and backlinks").first().waitFor();
    await screenshot(page, "e2e-first-run");
  });

  test("create, edit and reload keeps the document", async () => {
    await createDoc(page, "Groceries", "Tomatoes and coffee");
    await untilSaved(page, "Groceries", "Tomatoes and coffee");
    await reload();
    await treeItem(page, "Groceries").click();
    await activeEditor(page).getByText("Tomatoes and coffee").waitFor();
  });

  test("rename inline and move by drag and drop into another document, each undone", async () => {
    await createDoc(page, "Draft");
    await treeItem(page, "Draft").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const input = tree(page).getByRole("textbox", { name: "Document title" });
    await input.fill("Final");
    await input.press("Enter");
    await treeItem(page, "Final").waitFor();
    await undo();
    await treeItem(page, "Draft").waitFor();
    await redo();
    await treeItem(page, "Final").waitFor();

    await createDoc(page, "Folder");
    await createDoc(page, "Child");
    await treeItem(page, "Child").dragTo(treeItem(page, "Folder"));
    await until(
      async () => (await treeItem(page, "Folder").getAttribute("aria-expanded")) === "true",
      5000,
      "folder expands",
    );
    await expect(treeItem(page, "Child").getAttribute("aria-level")).resolves.toBe("2");
    await undo();
    await until(
      async () => (await treeItem(page, "Child").getAttribute("aria-level")) === "1",
      5000,
      "child back at top",
    );
  });

  test("delete to trash, undo, delete again, restore from the trash, purge", async () => {
    await createDoc(page, "Old idea");
    await treeItem(page, "Old idea").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to trash" }).click();
    await until(async () => (await treeItem(page, "Old idea").count()) === 0, 5000, "deleted");
    await undo();
    await treeItem(page, "Old idea").waitFor();

    await treeItem(page, "Old idea").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to trash" }).click();
    await page.getByRole("link", { name: "Trash" }).click();
    const item = page.getByTestId("trash-item").filter({ hasText: "Old idea" });
    await item.waitFor();
    await screenshot(page, "e2e-trash");
    await item.getByRole("button", { name: "Restore" }).click();
    await treeItem(page, "Old idea").waitFor();

    await treeItem(page, "Old idea").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to trash" }).click();
    await page.getByRole("link", { name: "Trash" }).click();
    await page.getByRole("button", { name: "Delete Old idea forever" }).click();
    await page
      .getByRole("alertdialog")
      .filter({ hasText: "Delete “Old idea” forever?" })
      .getByRole("button", { name: "Delete forever" })
      .click();
    await page
      .locator("[data-testid=tab-view][data-focused]")
      .getByText("The trash is empty")
      .waitFor();
  });
});

// The app's own new tab, from a tree row's menu (Cmd-click on the row is the browser's).
async function openInNewTab(page: Page, title: string) {
  await treeItem(page, title).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in new tab" }).click();
}

test("a tab can still undo after nine others were shown", async () => {
  for (let n = 1; n <= 9; n++) await createDoc(page, `Other ${n}`);
  await createDoc(page, "Draft", "first");
  await untilSaved(page, "Draft", "first");
  // What is typed half a second later is undone by itself.
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.keyboard.type("second");
  await untilSaved(page, "Draft", "first\n\nsecond");
  // Eight stay mounted.
  for (let n = 1; n <= 9; n++) {
    await openInNewTab(page, `Other ${n}`);
    await until(async () => (await tabs(page).count()) === n + 1, 5000, "its tab");
  }
  await tabs(page).nth(0).click();
  const second = activeEditor(page).getByText("second");
  await second.click();
  await page.keyboard.press(`${MOD}+z`);
  await until(async () => (await second.count()) === 0, 5000, "undone");
  expect(await activeEditor(page).textContent()).toContain("first");
});

describe("code blocks", () => {
  test("the language is picked from a searchable list, by keyboard", async () => {
    await createDoc(page, "Snippets", "```js ");
    await page.keyboard.type("let a = 1", { delay: 10 });
    const picker = activeEditor(page).getByRole("button", { name: /Code language/ });
    await picker.filter({ hasText: "js" }).waitFor();
    await picker.focus();
    await page.keyboard.press("Enter");
    const search = page.getByRole("searchbox", { name: "Search languages" });
    await search.waitFor();
    await page.keyboard.type("pyth", { delay: 10 });
    await page.keyboard.press("Enter");
    await picker.filter({ hasText: "python" }).waitFor();
    await untilSaved(page, "Snippets", "python let a = 1");
    await picker.click();
    await search.waitFor();
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "detached" });
  });
});

describe("tabs", () => {
  test("open in a new tab, switch, close, reopen, split, back and forward, restore after reload", async () => {
    await createDoc(page, "Alpha");
    await createDoc(page, "Beta");
    // Tree rows are links: Cmd-click is the browser's, a browser tab at the page's URL.
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      treeItem(page, "Alpha")
        .getByRole("link")
        .click({ modifiers: [MOD] }),
    ]);
    await until(async () => /\/d\/alpha-[0-9a-f]{32}$/.test(popup.url()), 5000, "page URL");
    await popup.close();
    await expect(tabs(page).count()).resolves.toBe(1);
    // The app's own new tab is in the row's menu.
    await openInNewTab(page, "Alpha");
    await until(async () => (await tabs(page).count()) === 2, 5000, "two tabs");
    await expect(activeTitle(page).inputValue()).resolves.toBe("Alpha");
    // A browser tab leaves Cmd+1…9, Cmd+W, Cmd+Shift+T and Cmd+[ / ] to the browser
    // (`isBrowserShortcut`), so this goes through the tabs, the palette and the browser's history.
    // Switch by clicking.
    await tabs(page).nth(0).click();
    await expect(activeTitle(page).inputValue()).resolves.toBe("Beta");
    await tabs(page).nth(1).click();
    await expect(activeTitle(page).inputValue()).resolves.toBe("Alpha");
    // Close and reopen.
    await tabs(page).nth(1).getByRole("button", { name: "Close tab" }).click();
    await until(async () => (await tabs(page).count()) === 1, 5000, "closed");
    await blur();
    await page.keyboard.press(`${MOD}+k`);
    const palette = page.getByRole("combobox", { name: "Command palette" });
    await palette.fill("reopen closed tab");
    await page.getByRole("option", { name: /Reopen closed tab/ }).waitFor();
    await palette.press("Enter");
    await until(async () => (await tabs(page).count()) === 2, 5000, "reopened");
    await blur();
    // Split right.
    await page.keyboard.press(`${MOD}+\\`);
    await until(async () => (await page.getByTestId("tab-group").count()) === 2, 5000, "split");
    await screenshot(page, "e2e-split");
    // Back and forward inside a tab.
    await treeItem(page, "Beta").click();
    await expect(activeTitle(page).inputValue()).resolves.toBe("Beta");
    const showing = (title: string) =>
      until(async () => (await activeTitle(page).inputValue()) === title, 5000, `shows ${title}`);
    await page.goBack();
    await showing("Alpha");
    await page.goForward();
    await showing("Beta");
    // The layout comes back after a reload.
    const before = await page.getByTestId("tab").allTextContents();
    await flushLayout();
    await reload();
    await until(
      async () => (await page.getByTestId("tab-group").count()) === 2,
      10_000,
      "restored split",
    );
    await until(
      async () =>
        JSON.stringify(await page.getByTestId("tab").allTextContents()) === JSON.stringify(before),
      10_000,
      "restored tabs",
    );
  });

  test("drag a tab to the right edge makes a split", async () => {
    await createDoc(page, "Left");
    await openInNewTab(page, "Getting started");
    await until(async () => (await tabs(page).count()) === 2, 5000, "two tabs");
    const group = page.getByTestId("tab-group").first();
    const box = (await group.boundingBox())!;
    await tabs(page)
      .nth(1)
      .dragTo(group, { targetPosition: { x: box.width - 20, y: box.height / 2 } });
    await until(
      async () => (await page.getByTestId("tab-group").count()) === 2,
      5000,
      "split by drag",
    );
  });
});

describe("navigation", () => {
  test("the address bar follows the focused tab; Back, Forward and a link work", async () => {
    const path = () => new URL(page.url()).pathname;
    const showing = (title: string) =>
      until(async () => (await activeTitle(page).inputValue()) === title, 5000, `shows ${title}`);
    await createDoc(page, "Alpha");
    await createDoc(page, "Beta");
    // The title is in the URL, in front of the id.
    await until(async () => /^\/d\/beta-[0-9a-f]{32}$/.test(path()), 5000, "a document URL");
    const beta = path();
    await treeItem(page, "Alpha").click();
    await showing("Alpha");
    await until(async () => /^\/d\/alpha-[0-9a-f]{32}$/.test(path()), 5000, "Alpha's URL");
    const alpha = path();
    expect(alpha).not.toBe(beta);

    await page.goBack();
    await showing("Beta");
    expect(path()).toBe(beta);
    await page.goForward();
    await showing("Alpha");
    expect(path()).toBe(alpha);

    // A reload stays on the page; a link opens its page beside what was open.
    await reload();
    await showing("Alpha");
    expect(path()).toBe(alpha);
    const before = await tabs(page).count();
    await flushLayout();
    await page.goto(new URL(beta, server.url).toString());
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    await showing("Beta");
    expect(await tabs(page).count()).toBe(before + 1);
    expect(path()).toBe(beta);
  });

  test("the browser tab has the page's title and icon", async () => {
    const favicon = () => page.locator('link[rel="icon"]').getAttribute("href");
    const titled = (title: string) =>
      until(async () => (await page.title()) === title, 5000, `the tab says ${title}`);
    await createDoc(page, "Alpha");
    await titled("Alpha");
    // Drawn by the browser under the app's CSP, not only set.
    expect(await favicon()).toStartWith("data:image/svg+xml,");
    const width = await page.evaluate(
      async (src) => {
        const image = new Image();
        image.src = src!;
        await image.decode();
        return image.naturalWidth;
      },
      await favicon(),
    );
    expect(width).toBeGreaterThan(0);

    await createDoc(page, "Beta");
    await titled("Beta");
    await treeItem(page, "Alpha").click();
    await titled("Alpha");
    await page.goBack();
    await titled("Beta");
  });

  test("full-text search finds body text", async () => {
    await createDoc(page, "Recipes", "Grandma's tomato soup with basil");
    await untilSaved(page, "Recipes", "basil");
    await blur();
    await page.keyboard.press(`${MOD}+Shift+f`);
    const field = page.getByRole("searchbox", { name: "Search documents" });
    await field.waitFor();
    await field.fill("basil");
    const result = page.getByTestId("search-result").filter({ hasText: "Recipes" });
    await result.waitFor();
    await screenshot(page, "e2e-search");
    await result.click();
    await until(
      async () => (await activeTitle(page).inputValue()) === "Recipes",
      5000,
      "opened result",
    );
  });

  test("search results are picked with the arrow keys", async () => {
    await createDoc(page, "Soup", "Tomato soup with basil");
    await untilSaved(page, "Soup", "basil");
    await createDoc(page, "Salad", "Mozzarella and basil");
    await untilSaved(page, "Salad", "basil");
    await blur();
    await page.keyboard.press(`${MOD}+Shift+f`);
    const field = page.getByRole("searchbox", { name: "Search documents" });
    await field.waitFor();
    await field.pressSequentially("basil");
    const results = page.getByTestId("search-result");
    await until(async () => (await results.count()) === 2, 5000, "two results");
    await page.keyboard.press("ArrowDown");
    const second = results.nth(1);
    await until(
      async () => (await second.getAttribute("data-focused")) !== null,
      5000,
      "second result highlighted",
    );
    expect(await field.evaluate((el) => el === document.activeElement)).toBe(true);
    const title = (await second.locator("span").first().textContent()) ?? "";
    await page.keyboard.press("Enter");
    await until(
      async () => (await activeTitle(page).inputValue()) === title,
      5000,
      "opened the highlighted result",
    );
  });

  test("sidebar collapses completely and comes back", async () => {
    const sidebarHidden = async () => !(await page.getByTestId("sidebar").isVisible());
    const sidebarWidth = () =>
      page.locator("#app-sidebar").evaluate((el) => el.getBoundingClientRect().width);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await until(sidebarHidden, 5000, "collapsed");
    await until(async () => (await sidebarWidth()) === 0, 5000, "collapsed to 0");
    await screenshot(page, "e2e-sidebar-collapsed");
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await page.getByTestId("sidebar").waitFor();
    // Also by keyboard.
    await blur();
    await page.keyboard.press(`${MOD}+Alt+[`);
    await until(sidebarHidden, 5000, "collapsed by key");
    await reload();
    await page.getByRole("button", { name: "Expand sidebar" }).waitFor();
    await until(sidebarHidden, 5000, "stays collapsed");
  });

  test("the sidebar's edge drags it collapsed and open", async () => {
    const handle = page.getByRole("separator", { name: "Resize sidebar" });
    const width = () =>
      page.locator("#app-sidebar").evaluate((el) => el.getBoundingClientRect().width);
    const drag = async (dx: number) => {
      const box = (await handle.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + dx, y, { steps: 12 });
      await page.mouse.up();
    };
    // Pushed past the midpoint below the minimum width, it collapses completely.
    await drag(-300);
    await until(async () => (await width()) === 0, 3000, "collapsed to 0");
    await until(async () => !(await page.getByTestId("sidebar").isVisible()), 3000, "collapsed");
    // Reopened from the tab row, it follows the pointer and keeps the width it is left at.
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await page.getByTestId("sidebar").waitFor();
    // Opened, and its spring at rest: the same width over four frames.
    await until(
      () =>
        page.locator("#app-sidebar").evaluate(
          (el) =>
            new Promise<boolean>((resolve) => {
              const widths: number[] = [];
              const step = () => {
                widths.push(el.getBoundingClientRect().width);
                if (widths.length < 4) requestAnimationFrame(step);
                else resolve(widths[0]! >= 200 && widths.every((w) => w === widths[0]));
              };
              requestAnimationFrame(step);
            }),
        ),
      3000,
      "reopened",
    );
    const target = (await width()) + 80;
    await drag(80);
    await until(async () => Math.abs((await width()) - target) < 2, 3000, "follows the pointer");
    await reload();
    await until(async () => Math.abs((await width()) - target) < 2, 3000, "width kept");
  });
});

describe("block handle", () => {
  async function handleBox() {
    const handle = page.getByRole("button", { name: "Block options" });
    await handle.waitFor();
    return (await handle.boundingBox())!;
  }

  // Comes in from the window's left edge along the row, as a pointer crossing the margin does,
  // then goes on to the handle, which has to stay where it was, and deletes its block from the
  // handle's menu.
  async function deleteFrom(x: number, y: number) {
    await page.mouse.move(5, y);
    await page.mouse.move(x, y, { steps: 8 });
    const at = await handleBox();
    const end = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(x + ((end.x - x) * i) / 8, y + ((end.y - y) * i) / 8);
      expect(await handleBox()).toEqual(at);
    }
    await page.mouse.click(end.x, end.y);
    await page.getByRole("menuitem", { name: "Delete" }).click();
  }

  test("is on the list item on the pointer's row, from the margin and for a nested item", async () => {
    await createDoc(page, "Lists", "- Fruit");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Apple", { delay: 10 });
    await page.keyboard.press("Enter");
    // An empty item's Enter takes it out a level.
    await page.keyboard.press("Enter");
    await page.keyboard.type("Bread", { delay: 10 });
    await page.keyboard.press("Enter");
    await page.keyboard.type("Butter", { delay: 10 });
    const editor = activeEditor(page);
    const line = async (text: string) =>
      (await editor.getByText(text, { exact: true }).boundingBox())!;

    // Left of the list, in the page margin.
    const list = (await editor.getByRole("list").first().boundingBox())!;
    const bread = await line("Bread");
    await deleteFrom(list.x - 10, bread.y + bread.height / 2);
    await editor.getByText("Bread", { exact: true }).waitFor({ state: "detached" });

    const apple = await line("Apple");
    await deleteFrom(apple.x + 10, apple.y + apple.height / 2);
    await editor.getByText("Apple", { exact: true }).waitFor({ state: "detached" });
    for (const text of ["Fruit", "Butter"]) await editor.getByText(text, { exact: true }).waitFor();
  });

  async function hoverLine(text: string) {
    const box = (await activeEditor(page).getByText(text, { exact: true }).boundingBox())!;
    await page.mouse.move(5, box.y + box.height / 2);
    await page.mouse.move(box.x + 10, box.y + box.height / 2, { steps: 8 });
  }

  const lines = () => activeEditor(page).locator("p").allInnerTexts();

  test("adds a block below with the / menu open from its +, and above with Option", async () => {
    await createDoc(page, "Adding", "First");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Second", { delay: 10 });
    const plus = page.getByRole("button", { name: "Add block" });

    await hoverLine("First");
    await plus.click();
    await page.getByRole("listbox", { name: "Insert block" }).waitFor();
    expect(await lines()).toEqual(["First", "/", "Second"]);
    await page.keyboard.press("Escape");

    // Holding the modifier must not hide the handle, as any other key does.
    await hoverLine("Second");
    await plus.click({ modifiers: ["Alt"] });
    await page.getByRole("listbox", { name: "Insert block" }).waitFor();
    expect(await lines()).toEqual(["First", "/", "/", "Second"]);
  });

  test("is centred on a divider", async () => {
    await createDoc(page, "Divided", "Above");
    await page.keyboard.press("Enter");
    await page.keyboard.type("---", { delay: 10 });
    await page.keyboard.type("Below", { delay: 10 });
    const rule = (await activeEditor(page).locator("hr").boundingBox())!;
    const middle = rule.y + rule.height / 2;
    await page.mouse.move(5, middle);
    await page.mouse.move(rule.x + 40, middle, { steps: 8 });
    const handle = await handleBox();
    expect(Math.abs(handle.y + handle.height / 2 - middle)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: "/tmp/lydie-divider-handle.png" });
  });

  test("stays while the pointer crosses a table row's grip, and goes when it leaves", async () => {
    await createDoc(page, "Gripped", "Above");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/table", { delay: 10 });
    await page.keyboard.press("Enter");
    const cell = (await activeEditor(page).locator("th").first().boundingBox())!;
    const y = cell.y + cell.height / 2;
    await page.mouse.move(cell.x + 40, y);
    await page.mouse.move(cell.x + 20, y, { steps: 4 });
    const at = await handleBox();
    const control = page.locator("[data-table-control=row]");
    await control.waitFor();
    const grip = (await control.boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, y, { steps: 4 });
    expect(await control.evaluate((el) => el.matches(":hover"))).toBe(true);
    expect(await handleBox()).toEqual(at);

    await page.mouse.move(5, 5);
    await page.getByRole("button", { name: "Block options" }).waitFor({ state: "hidden" });
  });

  test("drags every block of a selection from the handle of one of them", async () => {
    await createDoc(page, "Selection", "One");
    for (const text of ["Two", "Three", "Four"]) {
      await page.keyboard.press("Enter");
      await page.keyboard.type(text, { delay: 10 });
    }
    const editor = activeEditor(page);
    const one = (await editor.getByText("One", { exact: true }).boundingBox())!;
    await page.mouse.click(one.x + 2, one.y + one.height / 2);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");

    await hoverLine("Two");
    const grip = (await page.getByRole("button", { name: "Block options" }).boundingBox())!;
    const four = (await editor.getByText("Four", { exact: true }).boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(four.x + 200, four.y + four.height - 2, { steps: 12 });
    await page.mouse.up();
    await until(async () => (await lines()).join() === "Three,Four,One,Two", 3000, "moved");
  });
});

// The editor's typing rules and keys, typed with real key events: the unit tests drive the same
// rules through ProseMirror's props in happy-dom, which skips the browser's own input handling.
describe("typing", () => {
  // The open document, a block per line, indented by depth, with the attributes that matter here.
  // Marks wrap their text as <mark>…</mark>. Trailing empty paragraphs are left out: Markdown
  // cannot store them.
  async function outline(): Promise<string[]> {
    return await activeEditor(page).evaluate((root) => {
      type Json = {
        type: string;
        attrs?: Record<string, unknown>;
        content?: Json[];
        text?: string;
        marks?: { type: string }[];
      };
      const json: Json = (root as any).editor.getJSON();
      const lines: string[] = [];
      const inline = (node: Json): string => {
        if (node.type === "wikiLink") return `{wikiLink ${String(node.attrs?.target)}}`;
        if (node.type === "hardBreak") return "{br}";
        let text = node.text ?? `{${node.type}}`;
        for (const mark of node.marks ?? []) text = `<${mark.type}>${text}</${mark.type}>`;
        return text;
      };
      const walk = (node: Json, depth: number) => {
        const attrs = ["level", "language", "checked", "kind", "fold"]
          .filter((key) => node.attrs?.[key] != null)
          .map((key) => `${key}=${String(node.attrs![key])}`);
        const head = attrs.length ? `${node.type}(${attrs.join(",")})` : node.type;
        const children = node.content ?? [];
        const inlineTypes = ["text", "wikiLink", "hardBreak"];
        if (children.length && children.every((child) => inlineTypes.includes(child.type))) {
          lines.push(`${"  ".repeat(depth)}${head} ${children.map(inline).join("")}`);
          return;
        }
        lines.push(`${"  ".repeat(depth)}${head}`);
        for (const child of children) walk(child, depth + 1);
      };
      const blocks = [...(json.content ?? [])];
      while (blocks.length > 1 && blocks.at(-1)?.type === "paragraph" && !blocks.at(-1)?.content)
        blocks.pop();
      for (const block of blocks) walk(block, 0);
      return lines;
    });
  }

  // The browser moves the caret for arrow keys and ProseMirror reads it on `selectionchange`, a
  // task later; a person's next key comes after it, a script's can come before.
  async function caretSettled() {
    await until(
      async () =>
        await activeEditor(page).evaluate((root) => {
          const view = (root as any).editor.view;
          const dom = getSelection();
          if (!dom?.focusNode) return false;
          return view.posAtDOM(dom.focusNode, dom.focusOffset) === view.state.selection.head;
        }),
      2000,
      "the editor's caret to follow the browser's",
    );
  }

  // Plain text pasted where the focus is, as the browser hands a paste to the page.
  async function paste(text: string) {
    await page.evaluate((plain) => {
      const data = new DataTransfer();
      data.setData("text/plain", plain);
      const event = new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      });
      document.activeElement?.dispatchEvent(event);
    }, text);
  }

  // "{Enter}", "{Shift+Tab}", "{Mod+b}" press keys, "{paste text}" pastes text; the rest is
  // typed a character at a time.
  async function keys(input: string) {
    for (const part of input.split(/(\{[^}]+\})/).filter(Boolean)) {
      if (part.startsWith("{paste ")) {
        await paste(part.slice("{paste ".length, -1));
      } else if (part.startsWith("{") && part.length > 2) {
        const key = part.slice(1, -1);
        await page.keyboard.press(key.replace("Mod", MOD));
        if (/^(Arrow|Home|End|Shift\+(Home|End|Arrow(Left|Right)))/.test(key)) await caretSettled();
      } else {
        await page.keyboard.type(part, { delay: 10 });
      }
    }
  }

  // Expected values are what Notion and the TipTap editor before Plume did.
  const cases: [string, string, string[]][] = [
    ["heading", "# Title{Enter}body", ["heading(level=1) Title", "paragraph body"]],
    [
      "list with Return, Tab and Shift-Tab",
      "- one{Enter}{Tab}two{Enter}{Shift+Tab}three",
      [
        "bulletList",
        "  listItem",
        "    paragraph one",
        "    bulletList",
        "      listItem",
        "        paragraph two",
        "  listItem",
        "    paragraph three",
      ],
    ],
    [
      "Return on an empty item leaves the list",
      "- one{Enter}{Enter}after",
      ["bulletList", "  listItem", "    paragraph one", "paragraph after"],
    ],
    [
      "numbered list",
      "1. first{Enter}second",
      ["orderedList", "  listItem", "    paragraph first", "  listItem", "    paragraph second"],
    ],
    ["Mod-Alt-1 takes a list item out as a heading", "- one{Mod+Alt+1}", ["heading(level=1) one"]],
    ["task", "[] buy milk", ["taskList", "  taskItem(checked=false)", "    paragraph buy milk"]],
    ["quote", "> wise words", ["blockquote", "  paragraph wise words"]],
    ["code fence", "```js{Enter}let a = 1", ["codeBlock(language=js) let a = 1"]],
    ["callout", "> [!note] remember", ["callout(kind=note)", "  paragraph remember"]],
    ["bold rule", "a **b** c", ["paragraph a <bold>b</bold> c"]],
    ["highlight rule", "a ==b== c", ["paragraph a <highlight>b</highlight> c"]],
    ["wiki link typed whole", "see [[Page]] now", ["paragraph see {wikiLink Page} now"]],
    ["Mod-b", "a {Mod+b}b{Mod+b} c", ["paragraph a <bold>b</bold> c"]],
    ["Backspace right after a rule takes it back", "- {Backspace}x", ["paragraph - x"]],
    ["Mod-z right after a rule takes it back", "# {Mod+z}x", ["paragraph # x"]],
    [
      "Return in the middle of a paragraph splits it",
      "onetwo{ArrowLeft}{ArrowLeft}{ArrowLeft}{Enter}",
      ["paragraph one", "paragraph two"],
    ],
    [
      "Backspace at a block's start joins it to the one before",
      "one{Enter}two{ArrowLeft}{ArrowLeft}{ArrowLeft}{Backspace}",
      ["paragraph onetwo"],
    ],
    ["Mod-d duplicates the block", "one{Mod+d}", ["paragraph one", "paragraph one"]],
    [
      "Mod-d on blocks selected with Escape and Shift-ArrowDown",
      "one{Enter}two{ArrowUp}{Escape}{Shift+ArrowDown}{Mod+d}",
      ["paragraph one", "paragraph two", "paragraph one", "paragraph two"],
    ],
    [
      "Mod-Shift-ArrowDown moves selected blocks",
      "one{Enter}two{Enter}three{ArrowUp}{ArrowUp}{Escape}{Shift+ArrowDown}{Mod+Shift+ArrowDown}",
      ["paragraph three", "paragraph one", "paragraph two"],
    ],
    [
      "a URL pasted over a selection links it",
      "word{Shift+Home}{paste https://example.com}",
      ["paragraph <link>word</link>"],
    ],
    [
      "several lines pasted into bold text: its marks, no blank lines",
      "{Mod+b}x{paste one\n\ntwo}",
      ["paragraph <bold>xone</bold>", "paragraph <bold>two</bold>"],
    ],
    [
      "callout from the / menu",
      "/callout{Enter}remember",
      ["callout(kind=note)", "  paragraph remember"],
    ],
    [
      "Tab on a table Escape selected goes into its first cell",
      "/table{Enter}{Escape}{Tab}x",
      [
        "table",
        ...[0, 1, 2].flatMap((row) => [
          "  tableRow",
          ...[0, 1, 2].flatMap((column) => [
            row === 0 ? "    tableHeader" : "    tableCell",
            row === 0 && column === 0 ? "      paragraph x" : "      paragraph",
          ]),
        ]),
      ],
    ],
    [
      "typing over blocks selected with Escape and Shift-ArrowDown keeps them",
      "one{Enter}two{ArrowUp}{Escape}{Shift+ArrowDown}x",
      ["paragraph one", "paragraph two"],
    ],
    [
      "Mod-Alt-9 turns the line into a sub-page",
      "Plans{Mod+Alt+9}",
      ["paragraph {wikiLink Plans}"],
    ],
    [
      "Delete at the end of an item lifts a nested list's branching items",
      "- a{Enter}{Tab}b{Enter}{Tab}c{ArrowUp}{ArrowUp}{End}{Delete}",
      [
        "bulletList",
        "  listItem",
        "    paragraph a",
        "  listItem",
        "    paragraph b",
        "    bulletList",
        "      listItem",
        "        paragraph c",
      ],
    ],
    [
      "an image from Markdown",
      "![dot](data:image/gif;base64,R0lGODlhAQABAAAAACw=)",
      ["paragraph", "image"],
    ],
  ];

  test("Markdown at the start of a line, marks, keys and undo, from real key events", async () => {
    const got: Record<string, string[]> = {};
    const want: Record<string, string[]> = {};
    for (const [index, [name, input, expected]] of cases.entries()) {
      await createDoc(page, `Typing ${index}`);
      await until(
        async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
        3000,
        "editor focus",
      );
      await keys(input);
      // Some outcomes arrive a moment later (a sub-page is created first).
      await until(
        async () => JSON.stringify(await outline()) === JSON.stringify(expected),
        2000,
        name,
      ).catch(() => {});
      got[name] = await outline();
      want[name] = expected;
    }
    // One comparison, so a failure lists every case that differs.
    expect(got).toEqual(want);
  });

  test("Shift-click reaches from a selected block to the clicked one; a click under code adds a line", async () => {
    await createDoc(page, "Clicking");
    await until(
      async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
      3000,
      "editor focus",
    );
    // For 200 ms after focus ProseMirror takes a caret at the start of the page for a browser's reset and puts
    // it back: the last ArrowUp would be lost.
    await Bun.sleep(250);
    await keys("one{Enter}two{Enter}three{Enter}{ArrowUp}{ArrowUp}{ArrowUp}{Escape}");
    await activeEditor(page)
      .getByText("three", { exact: true })
      .click({ modifiers: ["Shift"] });
    await keys("{Backspace}");
    expect(await outline()).toEqual(["paragraph"]);
    await keys("> [!note] ```js{Enter}x");
    const callout = (await activeEditor(page).locator('[data-type="callout"]').boundingBox())!;
    await page.mouse.click(callout.x + callout.width / 2, callout.y + callout.height - 3);
    await page.keyboard.type("below");
    expect(await outline()).toEqual([
      "callout(kind=note)",
      "  codeBlock(language=js) x",
      "  paragraph below",
    ]);
  });

  test("a callout made closed is open while the caret is in it, and folding one never swallows the keys", async () => {
    await createDoc(page, "Folding");
    await until(
      async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
      3000,
      "editor focus",
    );
    const text = activeEditor(page).locator("[data-callout-content]");
    await keys("> [!note]- inside");
    await text.getByText("inside").waitFor();
    // Its document says closed all the while; leaving it shows that.
    expect(await outline()).toEqual(["callout(kind=note,fold=closed)", "  paragraph inside"]);
    await keys("{Enter}{Enter}after");
    await text.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Expand callout" }).click();
    await text.getByText("inside").click();
    await page.getByRole("button", { name: "Collapse callout" }).click();
    await text.waitFor({ state: "hidden" });
    await page.keyboard.type("kept ");
    expect(await outline()).toEqual([
      "callout(kind=note,fold=closed)",
      "  paragraph inside",
      "paragraph kept after",
    ]);
  });

  test.skipIf(browserType().name() !== "chromium")(
    "an input method's text goes in as it was committed, in a line and in a list item",
    async () => {
      await createDoc(page, "Composing");
      await until(
        async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
        3000,
        "editor focus",
      );
      const cdp = await page.context().newCDPSession(page);
      const compose = async (...texts: string[]) => {
        for (const text of texts) {
          await cdp.send("Input.imeSetComposition", {
            text,
            selectionStart: text.length,
            selectionEnd: text.length,
          });
        }
        await cdp.send("Input.insertText", { text: texts.at(-1)! });
      };
      await compose("に", "にほん", "日本");
      await keys("{Enter}- ");
      await compose("ㅎ", "하", "한");
      await keys("{Enter}x");
      const expected = [
        "paragraph 日本",
        "bulletList",
        "  listItem",
        "    paragraph 한",
        "  listItem",
        "    paragraph x",
      ];
      await until(
        async () => JSON.stringify(await outline()) === JSON.stringify(expected),
        3000,
        "the composed text",
      ).catch(() => {});
      expect(await outline()).toEqual(expected);
    },
  );

  test("the block menu turns the block it was opened for into another kind", async () => {
    await createDoc(page, "Turning", "first");
    await keys("{Enter}second");
    const line = (await activeEditor(page).getByText("first", { exact: true }).boundingBox())!;
    await page.mouse.move(5, line.y + line.height / 2);
    await page.mouse.move(line.x + 10, line.y + line.height / 2, { steps: 8 });
    await page.getByRole("button", { name: "Block options" }).click();
    await page.getByRole("menuitem", { name: "Turn into" }).click();
    await page.getByRole("menuitem", { name: "Heading 1", exact: true }).click();
    await until(
      async () => (await outline()).join() === "heading(level=1) first,paragraph second",
      3000,
      "the first block a heading",
    );
  });

  test("Mod-Enter beside a wiki link opens its page", async () => {
    await createDoc(page, "Linked");
    await createDoc(page, "Linking");
    await until(
      async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
      3000,
      "editor focus",
    );
    await keys("see [[Linked]]");
    expect(await outline()).toEqual(["paragraph see {wikiLink Linked}"]);
    await keys("{Mod+Enter}");
    await until(
      async () => (await activeTitle(page).inputValue()) === "Linked",
      5000,
      "Linked open",
    );
  });

  // Chromium only: an IME's composition through the DevTools protocol, as a Japanese keyboard
  // sends it, inside a block a rule just made.
  test.skipIf((process.env.BROWSER ?? "chromium") !== "chromium")(
    "text composed with an IME lands once, in the block a rule made",
    async () => {
      await createDoc(page, "Composed", "- ");
      const cdp = await context.newCDPSession(page);
      for (const text of ["に", "にほ", "にほん"]) {
        await cdp.send("Input.imeSetComposition", {
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
        });
      }
      await cdp.send("Input.insertText", { text: "日本" });
      await keys(" **go**");
      expect(await outline()).toEqual([
        "bulletList",
        "  listItem",
        "    paragraph 日本 <bold>go</bold>",
      ]);
    },
  );
});

describe("settings", () => {
  test("reduce motion stops animations and transitions, also after a reload", async () => {
    // Elements on the page whose transition or animation takes time.
    const moving = () =>
      page.evaluate(
        () =>
          [...document.querySelectorAll("*")].filter((el) => {
            const { transitionDuration, animationDuration } = getComputedStyle(el);
            return `${transitionDuration},${animationDuration}`
              .split(",")
              .some((duration) => Number.parseFloat(duration) > 0.001);
          }).length,
      );
    const toggle = () => page.getByRole("switch", { name: "Reduce motion" });
    expect(await moving()).toBeGreaterThan(0);

    await page.goto(new URL("/settings/preferences", server.url).toString());
    await toggle().waitFor();
    await screenshot(page, "e2e-reduce-motion");
    await toggle().press("Space");
    await until(async () => (await moving()) === 0, 3000, "nothing to move");

    await reload();
    expect(await moving()).toBe(0);

    await toggle().waitFor();
    await toggle().press("Space");
    await until(async () => (await moving()) > 0, 3000, "motion again");
  });
});

describe("storage", () => {
  test("the tree with nothing expanded is the top level, asked once and watched", async () => {
    await createDoc(page, "Garden");
    const read = await page.evaluate(async () => {
      const { backend } = (window as any).__lydie.host;
      const { workspaceId } = backend.info;
      const all: any[] = await backend.query("doc.tree", { workspaceId });
      const garden = all.find((entry) => entry.title === "Garden");
      await backend.ops.doc.create({ workspaceId, parentId: garden.id, title: "Shed" });
      const input = { workspaceId, expanded: [] };
      const handle = backend.live("doc.tree", input);
      const watched = await new Promise<any[]>((resolve) => {
        const look = () => {
          const { data, isLoading } = handle.getSnapshot();
          if (!isLoading) resolve(data);
        };
        handle.subscribe(look);
        look();
      });
      const titles = (entries: any[]) => entries.map((entry) => entry.title);
      return {
        asked: titles(await backend.query("doc.tree", input)),
        watched: titles(watched),
        open: titles(await backend.query("doc.tree", { workspaceId, expanded: [garden.id] })),
      };
    });
    expect(read.asked).toContain("Garden");
    expect(read.asked).not.toContain("Shed");
    expect(read.watched).toEqual(read.asked);
    expect(read.open).toContain("Shed");
  });

  test("two pages of the app at once share one database, or hand it over cleanly", async () => {
    const second = await context.newPage();
    const secondErrors = watchErrors(second);
    await second.goto(server.url);
    const otherTab = second.getByText("Lydie is open in another tab");
    await Promise.race([
      second.getByTestId("app-shell").waitFor({ timeout: 30_000 }),
      otherTab.waitFor({ timeout: 30_000 }),
    ]);
    if (await otherTab.isVisible()) {
      // Single-tab browsers (no shared worker): the second page offers to take over.
      await createDoc(page, "Kept from page one");
      await second.getByRole("button", { name: "Use Lydie here" }).click();
      await second.getByTestId("app-shell").waitFor({ timeout: 30_000 });
      await page.getByText("Lydie was opened in another tab").waitFor();
      await treeItem(second, "Kept from page one").waitFor({ timeout: 10_000 });
      expect(secondErrors).toEqual([]);
      return;
    }
    await createDoc(page, "From page one");
    await createDoc(second, "From page two");
    await treeItem(second, "From page one").waitFor({ timeout: 10_000 });
    await treeItem(page, "From page two").waitFor({ timeout: 10_000 });
    await second.close();
    await reload();
    await treeItem(page, "From page one").waitFor();
    await treeItem(page, "From page two").waitFor();
    expect(secondErrors).toEqual([]);
  });
});
