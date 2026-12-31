// The real UI in the desktop app on a folder: typing in a note changes only that block of the
// file. Loads apps/web/.e2e/desktop over the app scheme (LYDIE_WEB_DIST); the desktop `test:e2e`
// script builds it first, so this never runs against a stale apps/web/dist.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";

import { closeDialogs } from "./dialogs.ts";
import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");
const webDist = resolve(import.meta.dirname, "../../web/.e2e/desktop");
const webBuild = join(webDist, "index.html");

const ORIGINAL =
  "---\ntags: [demo]\n# a comment Lydie must keep\n---\n" +
  "First   paragraph,  odd spacing.\n\n" +
  "*   star bullet\n*   another\n\n" +
  "Last paragraph.\n";

let base: string;
let folder: string;
let app: ElectronApplication;
let page: Page;

if (!existsSync(webBuild)) throw new Error("No web build: run `bun run test:e2e`, which makes it");

describe("desktop UI on a folder", () => {
  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-ui-")));
    folder = join(base, "vault");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "Note.md"), ORIGINAL);
    await writeFile(join(folder, "Other.md"), "Other note.\n");
    // For the link settings: a unique note two folders down, and two notes named Plan.
    await mkdir(join(folder, "Projects", "Notes"), { recursive: true });
    await mkdir(join(folder, "Archive"), { recursive: true });
    await writeFile(join(folder, "Projects", "Notes", "Daily log.md"), "Daily.\n");
    await writeFile(join(folder, "Projects", "Plan.md"), "Plan.\n");
    await writeFile(join(folder, "Archive", "Plan.md"), "Old plan.\n");
    await writeFile(join(folder, "Links.md"), "Links:\n");
    await writeFile(join(folder, "Recipe.md"), "Two eggs.\n");
    app = await electron.launch({
      executablePath: electronBinary,
      args: [mainScript, `--open-folder=${folder}`],
      env: launchEnv({ LYDIE_USER_DATA: join(base, "user-data"), LYDIE_WEB_DIST: webDist }),
    });
    page = await app.firstWindow();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  });

  afterAll(async () => {
    await app?.close();
    await rm(base, { recursive: true, force: true });
  });

  // The tests share one window: a dialog a failed test left open would block every later one.
  afterEach(async () => {
    await closeDialogs(page, "ui", app);
  });

  it("settings stay clear of the window buttons, and Mod+K searches them", async () => {
    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("core.openSettings"));
    const settings = page.getByRole("dialog", { name: "Settings" });
    const search = settings.getByRole("searchbox", { name: "Search settings" });
    await search.waitFor();
    const buttons = await page.evaluate(() => {
      const { titleBar } = (window as any).__lydie.host.platform.windows.state();
      return titleBar.style === "native" ? 0 : titleBar.height;
    });
    const top = await poll(
      async () => (await settings.boundingBox())?.y ?? -1,
      (y) => y >= buttons,
    );
    expect(top).toBeGreaterThanOrEqual(buttons);

    await settings.getByRole("button", { name: "General", exact: true }).focus();
    await page.keyboard.press("ControlOrMeta+K");
    expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.type("version history");
    await page.keyboard.press("Enter");
    const section = settings.getByRole("region", { name: "Version history" });
    const inView = await poll(
      async () =>
        (await section.count()) > 0 &&
        section.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight;
        }),
      Boolean,
    );
    expect(inView).toBe(true);
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });
  });

  it("typing changes only the edited block on disk", async () => {
    const tree = page.getByRole("tree", { name: "Documents" });
    await tree.getByRole("treeitem").filter({ hasText: "Note" }).first().click();
    const editor = page.locator("[data-testid=tab-view][data-focused] [data-doc-content]");
    const last = editor.getByText("Last paragraph.");
    await last.waitFor();
    await last.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Typed in Lydie.", { delay: 10 });
    const expected = ORIGINAL.replace("Last paragraph.", "Last paragraph. Typed in Lydie.");
    const disk = await poll(
      () => readFile(join(folder, "Note.md"), "utf8"),
      (text) => text === expected,
      10_000,
    );
    expect(disk).toBe(expected);
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-vault.png") });
  });

  it("shows a note another program writes into the folder", async () => {
    await writeFile(join(folder, "Dropped.md"), "Dropped by another program.\n");
    const tree = page.getByRole("tree", { name: "Documents" });
    await tree
      .getByRole("treeitem")
      .filter({ hasText: "Dropped" })
      .first()
      .waitFor({ timeout: 10_000 });
  });

  it("links typed with [[ follow the folder's link settings, changed live", async () => {
    await page
      .getByRole("tree", { name: "Documents" })
      .getByRole("treeitem", { name: /^Links/ })
      .click();
    const editor = page.locator("[data-testid=tab-view][data-focused] [data-doc-content]");
    await editor.getByText("Links:").click();
    const setSettings = (patch: object) =>
      page.evaluate(async (patch) => {
        const settings = (window as any).__lydie.host.app.services.vault.settings;
        await settings.set(patch);
        return settings.current();
      }, patch);
    const link = async (query: string, pick: RegExp) => {
      await page.keyboard.press("End");
      await page.keyboard.type(` [[${query}`, { delay: 15 });
      const menu = page.getByRole("listbox", { name: "Link to document" });
      await menu.getByRole("option", { name: pick }).first().waitFor({ timeout: 10_000 });
      await page.keyboard.press("Enter");
    };
    const disk = (accept: (text: string) => boolean) =>
      poll(() => readFile(join(folder, "Links.md"), "utf8"), accept, 10_000);

    // Markdown, relative to the linking note (top level here).
    expect(await setSettings({ linkFormat: "markdown", linkPath: "relative" })).toMatchObject({
      linkFormat: "markdown",
      linkPath: "relative",
    });
    await link("Daily", /Daily log/);
    let text = await disk((t) => t.includes("](Projects/Notes/Daily%20log.md)"));
    expect(text).toContain("[Daily log](Projects/Notes/Daily%20log.md)");

    // Changed in the same window: wiki links with the full path.
    await setSettings({ linkFormat: "wiki", linkPath: "absolute" });
    await link("Daily", /Daily log/);
    text = await disk((t) => t.includes("[[Projects/Notes/Daily log]]"));
    expect(text).toContain("[[Projects/Notes/Daily log]]");

    // Shortest: a unique name stays short; a shared name gets its path.
    await setSettings({ linkFormat: "wiki", linkPath: "shortest" });
    await link("Daily", /Daily log/);
    await link("Plan", /Plan/);
    text = await disk(
      (t) => /\[\[(Projects|Archive)\/Plan\]\]/.test(t) && t.includes(" [[Daily log]]"),
    );
    expect(text).toContain(" [[Daily log]]");
    expect(text).toMatch(/\[\[(Projects|Archive)\/Plan\]\]/);
    await setSettings({ linkFormat: null, linkPath: null });
  });

  // An agent on the local MCP endpoint, as Claude Code or Cursor connects to it.
  async function asAgent(work: (client: Client) => Promise<void>) {
    const turn = (enabled: boolean) =>
      page.evaluate(
        (enabled) =>
          (window as any).lydiePlatform.services.request("lydie-vault", "mcpSetEnabled", {
            enabled,
          }),
        enabled,
      ) as Promise<{ url: string; tokenPath: string }>;
    const { url, tokenPath } = await turn(true);
    const token = (await readFile(tokenPath, "utf8")).trim();
    const client = new Client({ name: "claude-code", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      await work(client);
    } finally {
      await client.close();
      await turn(false);
    }
  }

  it("History takes back what an agent wrote, and undo takes that back", async () => {
    const reads = async (text: string) => {
      const disk = await poll(
        () => readFile(join(folder, "Recipe.md"), "utf8"),
        (now) => now === text,
        10_000,
      );
      expect(disk).toBe(text);
    };
    const tree = page.getByRole("tree", { name: "Documents" });
    await tree.getByRole("treeitem").filter({ hasText: "Recipe" }).first().click();
    const editor = page.locator("[data-testid=tab-view][data-focused] [data-doc-content]");
    await editor.getByText("Two eggs.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Some milk.", { delay: 10 });
    await reads("Two eggs. Some milk.\n");

    const id = await page.evaluate(async () => {
      const { backend } = (window as any).__lydie.host;
      const { workspaceId } = backend.info;
      const pages = await backend.query("doc.tree", { workspaceId });
      return pages.find((page: { title: string }) => page.title === "Recipe").id as string;
    });
    await asAgent(async (client) => {
      const result = await client.callTool({
        name: "update_doc",
        arguments: { id, edits: [{ oldStr: "Two eggs.", newStr: "Nine eggs." }] },
      });
      expect(result.isError).toBeFalsy();
    });
    await reads("Nine eggs. Some milk.\n");
    await editor.getByText("Nine eggs. Some milk.").waitFor();

    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("versions.show"));
    const versions = page.getByTestId("versions-panel").getByTestId("version");
    const mine = versions.filter({ hasText: "Edited by You" });
    await versions.filter({ hasText: "Edited by Claude Code" }).waitFor();
    await mine.getByRole("button").first().click();
    const changes = mine.getByTestId("version-changes");
    await changes.waitFor();
    const words = async (tag: "del" | "ins") =>
      (await changes.locator(tag).allInnerTexts()).map((text) => text.trim());
    expect([await words("del"), await words("ins")]).toEqual([["Two"], ["Nine"]]);
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-history.png") });

    await mine.getByRole("button", { name: "Restore this version" }).click();
    await page
      .getByRole("alertdialog")
      .or(page.getByRole("dialog"))
      .getByRole("button", { name: "Restore", exact: true })
      .click();
    await reads("Two eggs. Some milk.\n");
    await editor.getByText("Two eggs. Some milk.").waitFor();
    await versions.filter({ hasText: "Restored by You" }).waitFor();

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ControlOrMeta+z");
    await reads("Nine eggs. Some milk.\n");
    await editor.getByText("Nine eggs. Some milk.").waitFor();
  });

  it("tabs close, reopen and switch by keyboard, and a tab goes back and forward", async () => {
    const run = (command: string) =>
      page.evaluate((id) => (window as any).__lydie.host.app.runCommand(id), command);
    const open = (title: string, mode?: "tab") =>
      page.evaluate(
        async ({ title, mode }) => {
          const { host } = (window as any).__lydie;
          const { workspaceId } = host.backend.info;
          const pages = await host.backend.query("doc.tree", { workspaceId });
          const { id } = pages.find((page: { title: string }) => page.title === title);
          host.app.openDoc(id, mode ? { mode } : undefined);
        },
        { title, mode },
      );
    const press = async (keys: string) => {
      // Not into the text of a page.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press(keys);
    };
    const shows = (text: string) =>
      page
        .locator("[data-testid=tab-view][data-focused] [data-doc-content]")
        .filter({ hasText: text })
        .waitFor();
    const tabs = async (count: number) => {
      const found = await poll(
        () => page.getByTestId("tab").count(),
        (n) => n === count,
      );
      expect(found).toBe(count);
    };

    await run("core.closeAllTabs");
    await open("Other");
    await shows("Other note.");
    await open("Daily log", "tab");
    await shows("Daily.");
    await tabs(2);

    await press("ControlOrMeta+1");
    await shows("Other note.");
    await press("Control+Tab");
    await shows("Daily.");
    await press("ControlOrMeta+w");
    await shows("Other note.");
    await tabs(1);
    await press("ControlOrMeta+Shift+t");
    await shows("Daily.");
    await tabs(2);

    // A page no tab has, or its own tab would come to the front.
    await open("Links");
    await shows("Links:");
    await press("ControlOrMeta+BracketLeft");
    await shows("Daily.");
    await press("ControlOrMeta+BracketRight");
    await shows("Links:");
  });
});
