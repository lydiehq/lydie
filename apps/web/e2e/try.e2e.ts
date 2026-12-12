// The try-outs (src/try.tsx) in a page that is not the app (e2e/try-page), in a real browser.
// Run: `bun run test:e2e:try` (builds first). BROWSER=webkit runs it in WebKit.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";

import type { Browser, BrowserContext, Page } from "playwright";

import { launch, MOD, startServer, until, watchErrors } from "./helpers.ts";
import type { Server } from "./helpers.ts";

let server: Server;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let errors: string[];

beforeAll(async () => {
  server = await startServer(undefined, ".e2e/try");
  browser = await launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  page = await context.newPage();
  errors = watchErrors(page);
});

afterEach(async () => {
  await context.close();
  expect(errors).toEqual([]);
});

async function openTry(query: string) {
  await page.goto(server.url + query);
  await page.locator("#box[data-shown]").waitFor({ timeout: 60_000 });
}

const pageStyles = () =>
  page.evaluate(() => {
    const of = (selector: string, property: string) =>
      getComputedStyle(document.querySelector(selector)!).getPropertyValue(property);
    return {
      heading: of("h1", "font-size"),
      margin: of("h1", "margin-top"),
      paragraph: of("main > p", "background-color"),
      text: of("main > a", "text-decoration-line"),
      body: of("body", "color"),
    };
  });

const PAGE = {
  heading: "40px",
  margin: "10px",
  paragraph: "rgb(1, 2, 3)",
  text: "underline",
  body: "rgb(4, 5, 6)",
};

test("a template's try-out opens on the template, and leaves the page alone", async () => {
  await openTry("?template=recipes");
  const box = page.locator("#box");
  expect(await box.getByRole("tab", { selected: true }).first().innerText()).toContain(
    "Recipe book",
  );
  await box.locator("[data-card]").filter({ hasText: "Guacamole" }).waitFor();
  await box.getByText("You are trying the Recipe book template.").waitFor();
  expect(await page.title()).toBe("A page");
  expect(await pageStyles()).toEqual(PAGE);

  // It fills its box, in its own theme.
  const shell = box.getByTestId("app-shell");
  expect(await shell.evaluate((e) => [e.clientWidth, e.clientHeight])).toEqual([960, 600]);
  const canvas = await shell.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(canvas).toBe("rgb(18, 18, 18)");

  // What it puts in the body is the app's too.
  await box.getByRole("button", { name: "Display" }).click();
  const menu = page.locator("body > :not([data-lydie-page])").getByText("Columns by");
  expect(await menu.evaluate((e) => getComputedStyle(e).fontSize)).toBe("14px");
  expect(await pageStyles()).toEqual(PAGE);
  await page.keyboard.press("Escape");

  expect(
    await page.evaluate(async () => [
      ...Object.keys(localStorage),
      ...Object.keys(sessionStorage),
      ...(await indexedDB.databases()).map((db) => db.name),
    ]),
  ).toEqual([]);
});

test("the demo's try-out opens its tabs in order, under a title bar with room for window buttons", async () => {
  await openTry("?demo");
  const box = page.locator("#box");
  const tabs = box.getByTestId("tab-bar").getByRole("tab");
  expect((await tabs.allInnerTexts()).map((text) => text.trim())).toEqual([
    "Tasks",
    "Projects",
    "Homepage copy",
  ]);
  expect(await tabs.first().getAttribute("aria-selected")).toBe("true");
  await box.getByRole("tab", { name: "Board", selected: true }).waitFor();
  await box.getByRole("button", { name: /^Workspace: My notes/ }).waitFor();
  expect(await box.getByTestId("beta-notice").count()).toBe(0);
  expect(await pageStyles()).toEqual(PAGE);

  // The sidebar's first row is the title bar's, and the tab row is as tall.
  const edge = (await box.boundingBox())!;
  const sidebar = (await box.getByTestId("sidebar").boundingBox())!;
  const workspace = (await box.getByRole("button", { name: /^Workspace:/ }).boundingBox())!;
  const row = (await box.getByTestId("tab-bar").boundingBox())!;
  expect(sidebar.width).toBe(220);
  expect(workspace.y - edge.y).toBeGreaterThanOrEqual(44);
  expect(row.height).toBe(44);
});

test("a menu at the pointer opens there, wherever the box is", async () => {
  await openTry("?template=recipes");
  const tab = (await page.locator("#box").getByTestId("tab").first().boundingBox())!;
  const at = { x: tab.x + 50, y: tab.y + 10 };
  await page.mouse.click(at.x, at.y, { button: "right" });
  const menu = (await page.getByRole("menu").boundingBox())!;
  expect(Math.abs(menu.x - at.x)).toBeLessThan(8);
  expect(Math.abs(menu.y - at.y)).toBeLessThan(12);
});

test("the app's shortcuts work in it and nowhere else on the page", async () => {
  await openTry("?template=reading-list");
  const dialogs = page.getByRole("dialog");
  const box = page.locator("#box");

  await page.locator("h1").click();
  await page.keyboard.press(`${MOD}+k`);
  // Proves nothing opens, so there is no outcome to wait for.
  await page.waitForTimeout(300);
  expect(await dialogs.count()).toBe(0);

  await box.getByRole("tab").first().click();
  await page.keyboard.press(`${MOD}+k`);
  await dialogs.first().waitFor();
  await page.keyboard.press("Escape");
  await until(async () => (await dialogs.count()) === 0);

  // After a native drag WebKit sends no `pointerdown` for the next press.
  const card = (await box.locator("[data-card]").first().boundingBox())!;
  await page.mouse.move(card.x + 40, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(card.x + 80, card.y + 30, { steps: 5 });
  await page.mouse.up();
  await page.locator("h1").click();
  await page.keyboard.press(`${MOD}+k`);
  await page.waitForTimeout(300);
  expect(await dialogs.count()).toBe(0);
});

test("the try-out that is the page starts with the page's words in its first tab", async () => {
  await openTry("");
  await page.locator("#box").getByTestId("about").getByText("The page's own words").waitFor();
  await page.getByRole("treeitem", { name: /Getting started/ }).waitFor();
  await page.getByText("You are trying Lydie.").waitFor();
});
