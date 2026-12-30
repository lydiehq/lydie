// The quick-capture panel: with a folder open, quick capture is a small window of its own over
// whatever is in front, on the same folder. Loads apps/web/.e2e/desktop (LYDIE_WEB_DIST).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";

import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");
const webDist = resolve(import.meta.dirname, "../../web/.e2e/desktop");

let base: string;
let folder: string;
let app: ElectronApplication;
let page: Page;
let panel: Page;
let clipboard: string;

// What the system-wide shortcut does (a key press at OS level cannot be simulated here).
const quickCapture = () =>
  app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("quick-capture")?.click());

const panelVisible = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((w) => !w.isResizable() && w.isVisible()),
  );

if (!existsSync(join(webDist, "index.html")))
  throw new Error("No web build: run `bun run test:e2e`, which makes it");

describe("quick-capture panel", () => {
  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-panel-")));
    folder = join(base, "vault");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "Note.md"), "A note.\n");
    // Stands in for the clipboard, so the run leaves the real one alone.
    clipboard = join(base, "clipboard.txt");
    await writeFile(clipboard, "copied before Lydie started");
    app = await electron.launch({
      executablePath: electronBinary,
      args: [mainScript, `--open-folder=${folder}`],
      env: launchEnv({
        LYDIE_USER_DATA: join(base, "user-data"),
        LYDIE_WEB_DIST: webDist,
        LYDIE_CLIPBOARD: clipboard,
      }),
    });
    page = await app.firstWindow();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  });

  afterAll(async () => {
    await app?.close().catch(() => {});
    await rm(base, { recursive: true, force: true });
  });

  it("captures a page from the panel, opens it in the app window, and comes back", async () => {
    const opened = app.waitForEvent("window");
    await quickCapture();
    panel = await opened;
    const box = panel.getByRole("textbox", { name: "Capture" });
    await box.waitFor({ timeout: 30_000 });
    // Only the box: no app shell in the panel, and the window is as tall as the box.
    expect(await panel.getByTestId("app-shell").count()).toBe(0);
    expect(await poll(panelVisible, (visible) => visible)).toBe(true);
    const height = await panel.evaluate(() => window.innerHeight);
    expect(height).toBeLessThan(320);

    await panel.getByRole("button", { name: "New page" }).click();
    await box.fill("From the panel");
    await box.press("Enter");
    await box.pressSequentially("written elsewhere");
    await box.press("ControlOrMeta+Shift+Enter");

    // The page is in the folder, the app window shows it, and the panel is gone.
    const file = join(folder, "From the panel.md");
    await poll(
      async () => existsSync(file),
      (exists) => exists,
    );
    expect(await readFile(file, "utf8")).toContain("written elsewhere");
    await page
      .locator("[data-testid=tab-view][data-focused]")
      .getByText("written elsewhere")
      .waitFor();
    expect(await poll(panelVisible, (visible) => !visible)).toBe(false);

    // The same window again, empty.
    await quickCapture();
    await box.waitFor();
    expect(await poll(panelVisible, (visible) => visible)).toBe(true);
    expect(await box.textContent()).toBe("");
    await panel.keyboard.press("Escape");
    expect(await poll(panelVisible, (visible) => !visible)).toBe(false);
  });

  it("offers what was copied since the panel was last up, once", async () => {
    const box = panel.getByRole("textbox", { name: "Capture" });
    const offer = panel.getByRole("button", { name: /Add what you copied/ });
    // What was on the clipboard before the app started was never offered.
    expect(await offer.count()).toBe(0);

    await writeFile(clipboard, "Ferry leaves at 9:40");
    await quickCapture();
    await offer.waitFor();
    await panel.getByRole("button", { name: "Add to the inbox" }).click();
    await box.press("Tab");
    await box.getByText("Ferry leaves at 9:40").waitFor();
    await box.press("ControlOrMeta+Enter");
    const inbox = join(folder, "Inbox.md");
    const saved = await poll(
      async () => (existsSync(inbox) ? await readFile(inbox, "utf8") : ""),
      (text) => text.includes("Ferry leaves at 9:40"),
    );
    expect(saved).toContain("Ferry leaves at 9:40");
    expect(await poll(panelVisible, (visible) => !visible)).toBe(false);

    // Up again with nothing new copied: no offer, and the capture is listed under the box.
    await quickCapture();
    await panel
      .getByRole("region", { name: "Latest in the inbox" })
      .getByText("Ferry leaves at 9:40")
      .waitFor();
    expect(await offer.count()).toBe(0);
    await panel.keyboard.press("Escape");
    expect(await poll(panelVisible, (visible) => !visible)).toBe(false);
  });

  it("the panel closes with the folder's window", async () => {
    await page.close();
    // Windows and Linux quit with the last window: a process that is gone has no windows.
    const left = await poll(
      () =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0),
      (count) => count === 0,
    );
    expect(left).toBe(0);
  });
});
