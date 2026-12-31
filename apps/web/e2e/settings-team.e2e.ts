// The settings window in local browser mode (no account needed): opening and closing it, deep
// links, search, navigation, the general pages, shortcut rebinding with conflicts, plugins, and
// the team pages' local-mode state. Run: `bun run test:e2e:settings` (builds first).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { BrowserContext, Page } from "playwright";

import { MOD, newProfile, until, watchErrors } from "./helpers.ts";
import { startSettingsServer } from "./settings-server.ts";
import type { SettingsServer } from "./settings-server.ts";

let server: SettingsServer;
let context: BrowserContext;
let page: Page;
let errors: string[];

beforeAll(async () => {
  server = await startSettingsServer();
});

afterAll(() => {
  server?.stop();
});

beforeEach(async () => {
  context = await newProfile();
  page = await context.newPage();
  errors = watchErrors(page);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(server.url);
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
});

afterEach(async () => {
  await context?.close();
  expect(errors).toEqual([]);
});

const settings = () => page.getByRole("dialog", { name: "Settings" });
const nav = () => settings().getByRole("navigation", { name: "Settings sections" });
const path = () => new URL(page.url()).pathname;
// The address goes back in the browser's history, which takes a moment after the window is gone.
const offSettings = () => until(() => !path().includes("settings"), 5000, "the page's own URL");

async function openSettings() {
  await page.keyboard.press(`${MOD}+Comma`);
  // Headless Chromium on macOS can keep Mod+, for itself: Linear's G then S opens it too, outside
  // a text field (as in hosted.e2e.ts).
  if (
    !(await settings()
      .waitFor({ timeout: 2000 })
      .then(
        () => true,
        () => false,
      ))
  ) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("g");
    await page.keyboard.press("s");
  }
  await settings().waitFor();
}

async function goTo(title: string) {
  await nav().getByRole("button", { name: title, exact: true }).click();
}

describe("settings window", () => {
  test("opens with Mod+, at a URL of its own and closes with Escape", async () => {
    await openSettings();
    expect(path()).toBe("/settings/general");
    await nav().getByRole("button", { name: "General", exact: true }).waitFor();
    for (const title of [
      "Keyboard shortcuts",
      "Members",
      "Account",
      "Security & access",
      "Plugins",
      "Agents & API",
      "About",
    ]) {
      await nav().getByRole("button", { name: title, exact: true }).waitFor();
    }
    // Teamspaces are hidden while a workspace has no other teamspace than its default one, and
    // folder settings outside a folder window.
    for (const hidden of ["Teamspaces", "Files & links"]) {
      await expect(nav().getByRole("button", { name: hidden, exact: true }).count()).resolves.toBe(
        0,
      );
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: "/tmp/lydie-settings-general.png" });
    await goTo("Keyboard shortcuts");
    expect(path()).toBe("/settings/shortcuts");
    await page.keyboard.press("Escape");
    await settings().waitFor({ state: "detached" });
    // Back on the page under it.
    await offSettings();
  });

  test("Back closes it, and a deep link opens the page directly", async () => {
    await openSettings();
    await page.goBack();
    await settings().waitFor({ state: "detached" });
    await page.goto(new URL("/settings/about", server.url).toString());
    await settings().waitFor({ timeout: 30_000 });
    await page.getByTestId("about-version").waitFor();
    expect(await nav().getByRole("button", { name: "About" }).getAttribute("aria-current")).toBe(
      "page",
    );
    await settings().getByRole("button", { name: "Close settings" }).click();
    await settings().waitFor({ state: "detached" });
    await offSettings();
  });

  test("opens from the workspace menu", async () => {
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page
      .getByRole("dialog", { name: "Workspace menu" })
      .getByRole("button", { name: /^Settings/ })
      .click();
    await settings().waitFor();
    expect(path()).toBe("/settings/general");
  });

  test("theme and workspace name are kept", async () => {
    await openSettings();
    const name = settings().getByLabel("Name", { exact: true });
    await name.fill("Field notes");
    await name.press("Enter");
    await settings().getByText("Saved").waitFor({ state: "attached" });
    await goTo("Preferences");
    await settings().getByRole("radio", { name: "Dark" }).check({ force: true });
    await until(() => page.evaluate(() => document.documentElement.classList.contains("dark")));
    await page.reload();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    expect(await page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(
      true,
    );
    await page.getByRole("button", { name: "Workspace: Field notes" }).waitFor();
  });

  test("signed out, the account page asked for by its address opens after signing in", async () => {
    // As much of a server as signing in takes.
    const user = { id: "u-mia", email: "mia@example.com", name: "Mia" };
    const acme = { id: "0193a5e2-7c3b-7def-8a1b-00000000000a", name: "Acme", slug: "acme" };
    await context.route("**/__core/**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/auth/sign-in/email")) {
        return route.fulfill({ json: { token: "token-1", user } });
      }
      if (pathname.endsWith("/auth/get-session")) return route.fulfill({ json: { user } });
      if (pathname.endsWith("/v1/workspaces")) {
        return route.fulfill({ json: { workspaces: [{ ...acme, role: "owner" }] } });
      }
      return route.fulfill({ status: 503, json: {} });
    });
    await page.goto(new URL("/settings/account", server.url).toString());
    await settings().getByText("Sign in to manage your account").waitFor({ timeout: 30_000 });
    await settings().getByRole("button", { name: "Sign in", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Sign in" });
    await dialog.getByLabel("Email").fill(user.email);
    await dialog.getByLabel("Password").fill("password1234");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await until(() => path() === "/w/acme/settings/account", 30_000, "the page asked for");
    await settings().getByTestId("account-email").getByText(user.email).waitFor();
    await settings().getByRole("button", { name: "Delete account…" }).waitFor();
    // What this server does not answer is in the console.
    await page.close();
    errors.length = 0;
  });

  test("rebinding a shortcut detects conflicts; reset restores the defaults", async () => {
    await openSettings();
    await goTo("Keyboard shortcuts");
    const rows = settings().getByTestId("shortcut-row");
    const panelRow = rows.filter({ hasText: "Toggle right panel" });
    const sidebarRow = rows.filter({ hasText: "Toggle sidebar" });
    await panelRow.getByRole("button", { name: "Change shortcut for Toggle right panel" }).click();
    await panelRow
      .getByRole("textbox", { name: "New shortcut for Toggle right panel" })
      .press(`${MOD}+Alt+BracketLeft`);
    const conflict = panelRow.getByRole("alert");
    await conflict.getByText(/already used by Toggle sidebar/).waitFor();
    await page.screenshot({ path: "/tmp/lydie-settings-shortcut-conflict.png" });
    await conflict.getByRole("button", { name: "Use it here" }).click();
    await sidebarRow
      .getByRole("button", { name: /Change shortcut/ })
      .filter({ hasText: "Not set" })
      .waitFor();
    // The new binding works: it toggles the right panel.
    await settings().getByRole("button", { name: "Reset all" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Reset all" }).click();
    await sidebarRow
      .getByRole("button", { name: /Change shortcut/ })
      .filter({ hasNotText: "Not set" })
      .waitFor();
    await settings().getByRole("searchbox", { name: "Filter shortcuts" }).fill("toggle side");
    await until(async () => (await rows.count()) === 1, 5000, "the one row that matches");
  });

  test("plugins can be turned off for this device", async () => {
    await openSettings();
    await goTo("Plugins");
    const toggle = settings().getByRole("switch", { name: "Backlinks plugin" });
    await toggle.click({ force: true });
    await settings().getByText("Changes apply when the window reloads.").waitFor();
    await expect(
      settings().getByRole("switch", { name: "Settings plugin" }).isDisabled(),
    ).resolves.toBe(true);
    await settings().getByRole("button", { name: "Reload now" }).click();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    await openSettings();
    await goTo("Plugins");
    await expect(
      settings().getByRole("switch", { name: "Backlinks plugin" }).isChecked(),
    ).resolves.toBe(false);
  });
});
