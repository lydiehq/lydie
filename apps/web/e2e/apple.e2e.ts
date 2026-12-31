import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";

// "Continue with Apple" against a core that is set up with a stand-in for Apple (AGENTS.md,
// `test:e2e:apple`): the browser leaves for its page and comes back signed in.
import type { Browser, Page } from "playwright";

import { launch, MOD, startServer } from "./helpers.ts";
import type { Server } from "./helpers.ts";

const ORIGIN = process.env.LYDIE_WEB_ORIGIN ?? "http://localhost:3000";
const SHOTS = process.env.LYDIE_E2E_SHOTS;

let server: Server;
let browser: Browser;

beforeAll(async () => {
  server = await startServer(Number(new URL(ORIGIN).port), ".e2e/apple");
  browser = await launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

let shots = 0;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

async function open(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  return page;
}

async function openSignIn(page: Page) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press(`${MOD}+k`);
  const palette = page.getByRole("combobox", { name: "Command palette" });
  await palette.fill("Sign in");
  await page
    .getByRole("option", { name: /Sign in$/ })
    .first()
    .waitFor();
  await palette.press("Enter");
  return page.getByRole("dialog", { name: "Sign in", exact: true });
}

async function askApple(page: Page) {
  const dialog = await openSignIn(page);
  // Laid out, not as drawn: the dialog may still be opening.
  await dialog.getByRole("button", { name: "Continue with Apple" }).waitFor();
  const [google, apple] = await Promise.all(
    ["Continue with Google", "Continue with Apple"].map((name) =>
      dialog
        .getByRole("button", { name })
        .evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight]),
    ),
  );
  expect(apple![1]).toBeGreaterThanOrEqual(30);
  expect(apple).toEqual(google!);
  await shot(page, `dialog-${++shots}`);
  await dialog.getByRole("button", { name: "Continue with Apple" }).click();
  await page.getByLabel("Apple Account").waitFor();
}

async function approve(page: Page, name: string) {
  await page.getByLabel("Apple Account").fill(name);
  await page.getByLabel("Address to share").fill(`${name}@example.com`);
  await page.getByLabel("Name").fill("Maya Lind");
  await page.getByRole("button", { name: "Continue" }).click();
}

const waitForHosted = (page: Page) => page.getByTestId("sync-status").waitFor({ timeout: 60_000 });

test("signs up with Apple, sees how in Settings, signs in again and deletes the account", async () => {
  const name = `maya-${Date.now().toString(36)}`;
  const first = await open();
  await askApple(first);
  await approve(first, name);
  await waitForHosted(first);
  expect(first.url()).not.toContain("login");

  // Another browser: the same account.
  const page = await open();
  await askApple(page);
  await approve(page, name);
  await waitForHosted(page);
  // Headless Chromium on macOS can keep Mod+, for itself: G then S opens Settings too.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("navigation")
    .getByRole("button", { name: "Security & access", exact: true })
    .click();
  await settings.getByText("Using Sign in with Apple.").waitFor();
  await shot(page, "settings");
  await settings
    .getByRole("navigation")
    .getByRole("button", { name: "Account", exact: true })
    .click();
  expect(await settings.getByTestId("account-email").innerText()).toBe(`${name}@example.com`);

  await settings.getByRole("button", { name: "Delete account…" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete account" });
  await dialog.getByText("You sign in with Apple: this works").waitFor();
  await shot(page, "delete");
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: /Delete/ })
    .click();
  await page.getByTestId("sync-status").waitFor({ state: "detached", timeout: 30_000 });
});

test("cancelling at Apple comes back to the sign-in, saying so", async () => {
  const page = await open();
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await askApple(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  const dialog = page.getByRole("dialog", { name: "Sign in", exact: true });
  await dialog.getByRole("alert").waitFor({ timeout: 30_000 });
  expect(await dialog.getByRole("alert").innerText()).toBe("The sign-in was cancelled.");
});

test("a server that does not offer Apple gets no button for it", async () => {
  const page = await open();
  await page.route("**/v1/auth/social", (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "No such route" } },
    }),
  );
  const asked = page.waitForResponse("**/v1/auth/social");
  const dialog = await openSignIn(page);
  await asked;
  await dialog.getByRole("button", { name: "Continue with Google" }).waitFor();
  expect(await dialog.getByRole("button", { name: "Continue with Apple" }).count()).toBe(0);
});
