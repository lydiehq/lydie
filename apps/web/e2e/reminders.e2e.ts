// Reminders in a real browser: typing one, the chip and its time field, the list, done and snooze.
// Run: `bun run test:e2e:reminders` (builds first).
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";

import type { BrowserContext, Page } from "playwright";

import {
  activeEditor,
  activeTitle,
  newProfile,
  openApp,
  startServer,
  treeItem,
  until,
  untilSaved,
  watchErrors,
} from "./helpers.ts";
import type { Server } from "./helpers.ts";

let server: Server | null = null;
let url: string;
let context: BrowserContext;
let page: Page;
let errors: string[];

beforeAll(async () => {
  if (process.env.E2E_URL) url = process.env.E2E_URL;
  else {
    server = await startServer(undefined, process.env.E2E_DIST ?? ".e2e/reminders");
    url = server.url;
  }
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(async () => {
  context = await newProfile();
  page = await openApp(context, url);
  errors = watchErrors(page);
});

afterEach(async () => {
  await context?.close();
  expect(errors).toEqual([]);
});

async function note(title: string) {
  await page
    .getByRole("button", { name: /^New document/ })
    .first()
    .click();
  const field = activeTitle(page);
  await field.waitFor();
  await until(
    async () => await field.evaluate((el) => el === document.activeElement),
    3000,
    "title",
  );
  await field.pressSequentially(title, { delay: 5 });
  await page.keyboard.press("Enter");
  await until(
    async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
    3000,
    "editor focus",
  );
  await treeItem(page, title).first().waitFor();
}

const chip = () => activeEditor(page).locator('a[href^="lydie:remind/"]');
const items = () => page.getByTestId("reminder-item");

async function remind(when: string) {
  await page.keyboard.type(`@remind ${when}`, { delay: 5 });
  await page
    .getByRole("option", { name: /^Remind me/ })
    .first()
    .waitFor();
  await page.keyboard.press("Enter");
  await chip().first().waitFor();
}

test("set with @remind, listed, and done", async () => {
  await note("Bank");
  await page.keyboard.type("Call the bank ", { delay: 3 });
  await remind("tomorrow 9am");
  expect(await chip().textContent()).toMatch(/^\w{3} \d{1,2} \w{3} \d{4}, 09:00$/);
  await page.keyboard.type("about the loan", { delay: 3 });
  await untilSaved(page, "Bank", "about the loan");

  await page.getByRole("link", { name: "Reminders" }).click();
  await items().first().waitFor();
  expect(await items().count()).toBe(1);
  expect(await items().first().textContent()).toContain("Call the bank about the loan");
  expect(await page.getByTestId("reminders-due-count").count()).toBe(0);
  await page.screenshot({ path: "/tmp/lydie-reminders-list.png" });

  await page.getByRole("button", { name: /^Mark .* as done$/ }).click();
  await page.getByText("No reminders").waitFor();
});

test("a past time is due; snoozing moves it in the page", async () => {
  await note("Dentist");
  await page.keyboard.type("Book a time ", { delay: 3 });
  await remind("2020-01-06 08:00");
  const due = () => activeEditor(page).locator('[data-due="true"]');
  expect(await due().count()).toBe(1);
  const colour = () =>
    chip()
      .first()
      .evaluate((el) => getComputedStyle(el).color);
  const dueColour = await colour();
  await untilSaved(page, "Dentist", "08:00");
  const count = page.getByTestId("reminders-due-count");
  await count.waitFor();
  expect(await count.textContent()).toBe("1");

  await page.getByRole("link", { name: "Reminders" }).click();
  await page.getByRole("region", { name: "Due" }).waitFor();
  await page.getByRole("button", { name: /^Snooze/ }).click();
  await page.getByRole("menuitem", { name: "In a week" }).click();
  await page.getByRole("region", { name: "Upcoming" }).waitFor();
  expect(await count.count()).toBe(0);

  await items().first().getByRole("button").first().click();
  await chip().first().waitFor();
  expect(await chip().first().textContent()).toMatch(/, 09:00$/);
  expect(await chip().first().textContent()).not.toContain("2020");
  expect(await due().count()).toBe(0);
  expect(await colour()).not.toBe(dueColour);
});

test("the chip's menu changes the time", async () => {
  await note("Taxes");
  await remind("fri 9am");
  await chip().first().click();
  const menu = page.getByTestId("link-menu");
  await menu.waitFor();
  await page.screenshot({ path: "/tmp/lydie-reminders-chip.png" });
  const hour = menu.getByRole("spinbutton", { name: /hour/i });
  await hour.click();
  await page.keyboard.press("ArrowUp");
  await menu.getByRole("button", { name: "Set" }).click();
  await until(
    async () => ((await chip().first().textContent()) ?? "").endsWith(", 10:00"),
    3000,
    "time",
  );
  expect(await chip().first().getAttribute("href")).toMatch(/T10:00[+-]\d{2}:\d{2}$/);
});

test("says so when a reminder comes due while the app is open", async () => {
  await page.clock.install();
  await note("Oven");
  await page.keyboard.type("Take the bread out ", { delay: 3 });
  await remind("in 5 minutes");
  await untilSaved(page, "Oven", "Take the bread out");
  const count = page.getByTestId("reminders-due-count");
  expect(await count.count()).toBe(0);

  await page.clock.fastForward("06:00");
  await count.waitFor();
  const toast = page.getByText("Take the bread out", { exact: true });
  await toast.waitFor();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await chip().first().waitFor();
});
