// The real UI in the desktop app on a folder: typing in a note changes only that block of the
// file. Loads apps/web/.e2e/desktop over the app scheme (LYDIE_WEB_DIST); the desktop `test:e2e`
// script builds it first, so this never runs against a stale apps/web/dist.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

  it("exports a note as a PDF where the person picks", async () => {
    const target = join(base, "Other.pdf");
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
    }, target);
    const tree = page.getByRole("tree", { name: "Documents" });
    await tree.getByRole("treeitem").filter({ hasText: "Other" }).first().click();
    await page
      .locator("[data-testid=tab-view][data-focused] [data-doc-content]")
      .getByText("Other note.")
      .waitFor();
    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("export.export"));
    const dialog = page.getByRole("dialog", { name: "Export page" });
    await dialog.getByTestId("export-sheet").getByText("Other note.").waitFor();
    await dialog.getByRole("radio", { name: "PDF" }).check({ force: true });
    await dialog.getByRole("button", { name: "Export", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const pdf = await readFile(target);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
  });

  it("sends a note's data to a program added in Settings, after asking", async () => {
    const script = join(base, "receive.ts");
    const received = join(base, "received.json");
    await writeFile(
      script,
      'import { copyFileSync } from "node:fs";\ncopyFileSync(process.argv[2]!, process.argv[3]!);\n',
    );
    // The system's dialogs: the program picked, and the question answered "Allow".
    await app.evaluate(({ dialog }, program) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [program] });
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    }, process.execPath);
    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("core.openSettings"));
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Send to", exact: true }).click();
    if (process.platform === "darwin") {
      await settings.getByRole("radio", { name: "Program" }).check({ force: true });
    }
    await settings.getByRole("textbox", { name: "Name" }).fill("Receiver");
    await settings
      .getByRole("textbox", { name: "Arguments" })
      .fill(`"${script}" {json} "${received}"`);
    await settings.getByRole("checkbox", { name: "PDF" }).uncheck({ force: true });
    await settings.getByRole("checkbox", { name: "Data (JSON)" }).check({ force: true });
    await settings.getByRole("button", { name: "Choose program…" }).click();
    await settings.getByRole("list", { name: "Send to targets" }).getByText("Receiver").waitFor();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });

    const tree = page.getByRole("tree", { name: "Documents" });
    await tree.getByRole("treeitem").filter({ hasText: "Other" }).first().click();
    await page
      .locator("[data-testid=tab-view][data-focused] [data-doc-content]")
      .getByText("Other note.")
      .waitFor();
    const id = await page.evaluate(async () => {
      const [target] = await (window as any).__lydie.host.platform.sendTo.targets();
      return target.id as string;
    });
    await page.evaluate(
      (command) => (window as any).__lydie.host.app.runCommand(command),
      `export.send:${id}`,
    );
    const sent = await poll(
      async () => existsSync(received),
      (there) => there,
      20_000,
    );
    expect(sent).toBe(true);
    const data = JSON.parse(await readFile(received, "utf8")) as Record<string, unknown>;
    expect(data).toMatchObject({ version: 1, title: "Other", markdown: "Other note.\n" });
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
});
