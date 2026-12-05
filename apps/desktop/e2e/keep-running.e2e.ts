// "Keep Lydie running when its windows are closed": with it on, the app outlives its last window and
// comes back from the tray icon or a second launch; with it off, closing the last window quits.
// Windows and Linux only (macOS keeps apps in the Dock). The tray itself cannot be clicked here:
// the test sends the Tray object its click and presses the items of the menu it was given. Loads
// apps/web/.e2e/desktop (LYDIE_WEB_DIST), built by the desktop `test:e2e` script.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import type { Platform, WorkspaceScope } from "@lydie/platform";
import type { Menu, Tray } from "electron";
import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";

import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";
import { startAgain } from "./start-again.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");
const webDist = resolve(import.meta.dirname, "../../web/.e2e/desktop");
const LABEL = "Keep Lydie running when its windows are closed";

type Captured = { tray?: Tray; menu?: Menu };

let base: string;
let folder: string;
let env: Record<string, string>;
let app: ElectronApplication | null = null;
// Kept here: Playwright forgets an app's process once it has exited.
let child: ChildProcess;
let output = "";
let exited: Promise<number | null>;

async function launch(args: string[] = [], launchEnv = env): Promise<Page> {
  output = "";
  app = await electron.launch({
    executablePath: electronBinary,
    args: [mainScript, ...args],
    env: launchEnv,
  });
  child = app.process();
  child.stdout?.on("data", (chunk) => (output += String(chunk)));
  child.stderr?.on("data", (chunk) => (output += String(chunk)));
  exited = new Promise((done) => child.once("exit", done));
  const page = await app.firstWindow();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  return page;
}

const windowCount = () =>
  app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

// As the window's close button does.
async function closeLastWindow() {
  expect(await poll(windowCount, (count) => count === 1)).toBe(1);
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
}

async function staysWithoutWindows() {
  expect(await poll(windowCount, (count) => count === 0, 15_000)).toBe(0);
  // Proves the app does not exit, so there is no outcome to wait for.
  await sleep(1000);
  expect(child.exitCode).toBeNull();
}

// The window that opened shows the folder again, and no second one came with it.
async function reopened(): Promise<Page> {
  const page = (await poll(async () => app!.windows()[0], Boolean, 15_000))!;
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  const scope = (await page.evaluate(
    () => (window as unknown as { lydiePlatform: Platform }).lydiePlatform.scope,
  )) as WorkspaceScope;
  expect(scope).toMatchObject({ kind: "local", folder: { id: folder } });
  expect(await windowCount()).toBe(1);
  return page;
}

const pressTrayItem = (label: string) =>
  app!.evaluate((_electron, wanted) => {
    const { menu } = (globalThis as unknown as { captured: Captured }).captured;
    menu!.items.find((item) => item.label === wanted)!.click();
  }, label);

// The exit code of an app that quits by itself, or "running".
const exitCode = () => Promise.race([exited, sleep(20_000).then(() => "running" as const)]);

// A crash shows only as an exit code (on Windows the low byte of an NTSTATUS), so say what the
// app printed before it.
// `closedDatabases`: false when the vault closed with its window, long before the quit.
async function quitsCleanly({ closedDatabases = true } = {}) {
  const code = await exitCode();
  if (code !== 0) {
    console.error(`[e2e] the app ended with ${code} (signal ${child.signalCode}):\n${output}`);
  }
  expect(code).toBe(0);
  if (closedDatabases) expect(output).toContain("[lydie] databases closed");
}

describe.skipIf(process.platform === "darwin" || !existsSync(join(webDist, "index.html")))(
  "staying in the tray",
  () => {
    beforeAll(async () => {
      base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-tray-")));
      folder = join(base, "vault");
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "Note.md"), "Hello.\n");
      env = launchEnv({ LYDIE_USER_DATA: join(base, "user-data"), LYDIE_WEB_DIST: webDist });
    });

    afterAll(async () => {
      if (app && child.exitCode === null) await app.close();
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });

    it("is off by default: closing the last window quits", async () => {
      await launch([`--open-folder=${folder}`]);
      await closeLastWindow();
      await quitsCleanly();
    });

    it("turned on in Settings, the tray icon has the menu", async () => {
      const page = await launch();
      await app!.evaluate(({ Tray }) => {
        const captured: Captured = {};
        (globalThis as unknown as { captured: Captured }).captured = captured;
        // oxlint-disable-next-line typescript/unbound-method -- called with its own `this` below
        const setContextMenu = Tray.prototype.setContextMenu;
        Tray.prototype.setContextMenu = function (menu) {
          captured.tray = this;
          if (menu) captured.menu = menu;
          setContextMenu.call(this, menu);
        };
      });
      await page.evaluate(() =>
        (
          window as unknown as {
            __lydie: { host: { app: { runCommand(id: string): Promise<void> } } };
          }
        ).__lydie.host.app.runCommand("core.openSettings"),
      );
      const control = page.getByRole("switch", { name: LABEL });
      await control.waitFor({ state: "attached" });
      expect(await control.isChecked()).toBe(false);
      await page.getByText(LABEL, { exact: true }).scrollIntoViewIfNeeded();
      await control.click({ force: true });
      const read = () =>
        app!.evaluate(() =>
          (globalThis as unknown as { captured: Captured }).captured.menu?.items.map((item) => [
            item.label,
            item.accelerator ?? null,
          ]),
        );
      const quickCapture = await page.evaluate(() =>
        (window as unknown as { lydiePlatform: Platform }).lydiePlatform.shortcuts!.quickCapture(),
      );
      expect(await poll(read, Boolean)).toEqual([
        ["Open Lydie", null],
        ["New window", null],
        ["Quick capture", quickCapture],
        ["", null],
        ["Quit Lydie", null],
      ]);
      await page.screenshot({ path: join(tmpdir(), "lydie-desktop-keep-running.png") });
    });

    it("closing the last window leaves it running; the icon brings back one window", async () => {
      await closeLastWindow();
      await staysWithoutWindows();
      // A double click.
      await app!.evaluate(() => {
        const { tray } = (globalThis as unknown as { captured: Captured }).captured;
        tray!.emit("click");
        tray!.emit("click");
      });
      await reopened();
    });

    it("a second launch opens a window again, also for a link", async () => {
      for (const args of [[], ["lydie://open"]]) {
        await closeLastWindow();
        await staysWithoutWindows();
        expect(await startAgain(args, env)).toBe(0);
        await reopened();
      }
    });

    it("quick capture from the menu opens a window with the capture box", async () => {
      await closeLastWindow();
      await staysWithoutWindows();
      await pressTrayItem("Quick capture");
      const page = await reopened();
      await page.getByRole("dialog", { name: "Quick capture" }).waitFor();
    });

    it("Quit Lydie closes the databases and ends the app", async () => {
      await pressTrayItem("Quit Lydie");
      await quitsCleanly();
    });

    it("is remembered, quits with no window open, and turning it off applies at once", async () => {
      // A profile of its own where it was turned on before, so this does not build on the tests
      // above.
      const own = join(base, "remembered");
      const ownFolder = join(own, "vault");
      await mkdir(ownFolder, { recursive: true });
      await writeFile(join(ownFolder, "Note.md"), "Hello.\n");
      await mkdir(join(own, "user-data"));
      await writeFile(join(own, "user-data", "state.json"), JSON.stringify({ keepRunning: true }));
      const ownEnv = { ...env, LYDIE_USER_DATA: join(own, "user-data") };
      const args = [`--open-folder=${ownFolder}`];

      await launch(args, ownEnv);
      await closeLastWindow();
      await staysWithoutWindows();
      await app!.evaluate(({ app }) => app.quit()).catch(() => {});
      await quitsCleanly({ closedDatabases: false });

      const page = await launch(args, ownEnv);
      const states = await page.evaluate(async () => {
        const control = (window as unknown as { lydiePlatform: Platform }).lydiePlatform
          .keepRunning!;
        const before = (await control.state()).enabled;
        await control.setEnabled(false);
        return [before, (await control.state()).enabled];
      });
      expect(states).toEqual([true, false]);
      await closeLastWindow();
      await quitsCleanly();
    });
  },
);
