// Collections (databases in the code) in a real browser: create one, add properties and pages,
// edit cells from the keyboard, filter (chips) / sort / group, personal view changes and "Save for
// everyone", switch views, drag on the board, move on the calendar, inline embeds and "View of a
// collection…", templates and starters, a page an agent turns into a collection, the properties
// panel, automations and buttons, undo/redo across all of it, and reload. Elements are found
// by role, label or test id. Run:
// `bun run test:e2e:databases` (builds `.e2e/databases` first).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserContext, Locator, Page } from "playwright";

import { startDatabasesServer } from "./databases-server.ts";
import type { Server } from "./databases-server.ts";
import { installWorkCounter, scrollBy, seedWork, workOf } from "./databases-work.ts";
import { browserType, MOD, until, watchErrors } from "./helpers.ts";

let server: Server;
let context: BrowserContext;
let page: Page;
let errors: string[];

beforeAll(async () => {
  server = await startDatabasesServer();
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-db-e2e-"));
  context = await browserType().launchPersistentContext(dir, {
    viewport: { width: 1400, height: 900 },
  });
  context.on("close", () => rmSync(dir, { recursive: true, force: true }));
  page = await context.newPage();
  errors = watchErrors(page);
  await page.goto(server.url);
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
});

afterEach(async () => {
  await context?.close();
  expect(errors).toEqual([]);
});

// ---- Helpers

const focused = () => page.locator("[data-testid=tab-view][data-focused]");
const database = () => focused().getByTestId("database");
const grid = () => database().getByRole("grid", { name: "Table" });
const rowNamed = (title: string) =>
  grid().locator("[role=row][data-row-id]").filter({ hasText: title });
const cell = (title: string, col: number) =>
  rowNamed(title).locator(`[data-cell][data-c="${col}"]`);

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

async function newPage(title: string) {
  await page
    .getByRole("button", { name: /^New document/ })
    .first()
    .click();
  const field = focused().getByLabel("Title", { exact: true });
  await field.waitFor();
  await until(
    async () => await field.evaluate((el) => el === document.activeElement),
    3000,
    "title focus",
  );
  await field.pressSequentially(title, { delay: 5 });
  await page.keyboard.press("Enter");
  await until(
    async () =>
      await focused()
        .locator("[data-doc-content]")
        .evaluate((el) => el.contains(document.activeElement)),
    3000,
    "editor focus",
  );
}

async function slash(item: RegExp) {
  await page.keyboard.type("/collection", { delay: 10 });
  await page.getByRole("option", { name: item }).click();
}

async function addProperty(name: string, type: string) {
  await grid().getByRole("button", { name: "Add a property" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a property" });
  await dialog.getByLabel("Property name").fill(name);
  // Picking a type adds the property (`type` may carry its glyph: "# Number").
  await dialog.getByRole("button", { name: type.replace(/^\S+ /, ""), exact: true }).click();
  await grid().getByRole("columnheader").filter({ hasText: name }).waitFor();
}

// "New collection from template…" asks which starter to make.
async function pickStarter(name: string) {
  const dialog = page.getByRole("dialog", { name: "New collection from template" });
  await dialog.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await dialog.waitFor({ state: "detached" });
}

// A new collection opens with its title selected, so typing names it.
async function titleSelected(title: string) {
  const field = focused().getByLabel("Title", { exact: true });
  await until(
    async () =>
      (await field.count()) === 1 &&
      (await field.evaluate(
        (el: HTMLTextAreaElement, title) =>
          el === document.activeElement &&
          el.value === title &&
          el.selectionEnd - el.selectionStart === title.length,
        title,
      )),
    10_000,
    `"${title}" selected`,
  );
}

// The palette's "New collection" (blank), once it is open and done taking the focus (the page before
// it may show a collection of its own: Getting started does).
async function newCollection(): Promise<string> {
  await api(`(host) => host.app.runCommand("databases.new")`);
  await titleSelected("Untitled collection");
  await database().waitFor();
  return (await database().getAttribute("data-database-id"))!;
}

// Escape closes the topmost popover (focus may have left it when its content changed).
async function closePopover() {
  // A select's list inside the popover has to finish closing first, or it is what Escape closes.
  await until(async () => (await page.getByRole("listbox").count()) === 0, 3000, "list closed");
  const dialogs = page.getByRole("dialog");
  const count = await dialogs.count();
  if (count === 0) return;
  // In one go: half a second after it opens, react-aria blurs a dialog that has the focus itself and
  // focuses it again (for VoiceOver), and a key pressed in between goes to the page.
  await dialogs.last().evaluate((dialog: HTMLElement) => {
    dialog.focus();
    const escape = { key: "Escape", code: "Escape", bubbles: true, cancelable: true };
    dialog.dispatchEvent(new KeyboardEvent("keydown", escape));
    dialog.dispatchEvent(new KeyboardEvent("keyup", escape));
  });
  await until(async () => (await dialogs.count()) < count, 3000, "popover closed");
}

// The editor closed and the grid has the keyboard again.
async function editorClosed() {
  await until(
    async () => (await page.getByRole("dialog", { name: /^Edit / }).count()) === 0,
    3000,
    "editor closed",
  );
  await until(
    async () => await page.evaluate(() => document.activeElement?.getAttribute("role") === "grid"),
    3000,
    "grid focus",
  );
}

async function addRow(title: string) {
  await grid().getByRole("button", { name: "New", exact: true }).last().click();
  const editor = page.getByRole("dialog", { name: /^Edit / }).getByRole("textbox");
  await editor.waitFor();
  await editor.fill(title);
  await page.keyboard.press("Enter");
  await rowNamed(title).waitFor();
}

// A collection under a new page, shown there, then opened as a page.
async function createDatabase(): Promise<string> {
  await newPage("Project home");
  await slash(/^Collection(?! from)/);
  const inline = focused().getByTestId("inline-database");
  await inline.getByTestId("database").waitFor();
  await inline.getByRole("link", { name: /^Open as page/ }).click();
  await until(
    async () => (await focused().getByTestId("inline-database").count()) === 0,
    3000,
    "collection opened as a page",
  );
  await database().waitFor();
  return (await database().getAttribute("data-database-id"))!;
}

// The saved view as everyone sees it (personal changes are not in it).
async function savedView(databaseId: string, index = 0) {
  return api<{ id: string; config: { filter: unknown; sorts: unknown[] } }>(
    `async (host, { id, index }) => (await host.backend.query("database.get", { id }))[0].views[index]`,
    { id: databaseId, index },
  );
}

// Adds "property > value" through the chips: the menu, then the new chip's parts.
async function addNumberFilter(property: string, op: string, value: string) {
  await database().getByRole("button", { name: "Filter", exact: true }).click();
  await page
    .getByTestId("filter-menu")
    .getByRole("button", { name: new RegExp(property) })
    .click();
  // The new filter's value opens at once; set the condition first.
  await page.getByTestId("filter-value").waitFor();
  await closePopover();
  const chip = database().getByTestId("filter-chip").last();
  await chip.getByRole("button", { name: /^Filter condition/ }).click();
  await page
    .getByRole("dialog", { name: /^Filter condition/ })
    .getByRole("button", { name: op, exact: true })
    .click();
  await chip.getByRole("button", { name: /^Filter value/ }).click();
  await page.getByTestId("filter-value").getByLabel("Value").fill(value);
  await closePopover();
}

async function api<T>(fn: string, arg?: unknown): Promise<T> {
  return page.evaluate(
    // oxlint-disable-next-line typescript/no-implied-eval -- test-only code
    ({ fn, arg }) =>
      new Function("host", "arg", `return (${fn})(host, arg)`)((window as any).__lydie.host, arg),
    { fn, arg },
  ) as Promise<T>;
}

async function value(databaseId: string, title: string, key: string): Promise<unknown> {
  return api(
    `async (host, { databaseId, title, key }) => {
      const items = await host.backend.query("database.view", {
        databaseId,
        view: { config: { filter: null, groupBy: null } },
        window: { limit: 1000 },
      });
      const row = items.find((i) => i.kind === "row" && i.row.title === title);
      return row ? row.row.properties[key] ?? null : undefined;
    }`,
    { databaseId, title, key },
  );
}

async function texts(locator: Locator) {
  return (await locator.allTextContents()).map((t) => t.trim());
}

// ---- Tests

describe("database table", () => {
  test("create, add properties and rows, edit cells by keyboard, paste, delete, undo/redo, reload", async () => {
    const id = await createDatabase();
    await addProperty("Points", "# Number");
    await addProperty("Status", "◉ Select");
    for (const title of ["Alpha", "Beta", "Gamma"]) await addRow(title);
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-table.png" });

    // Select Alpha's Points cell, type to edit, Enter commits.
    await cell("Alpha", 1).click();
    await page.keyboard.type("5");
    // Keys right after Enter, without waiting for focus to settle, still reach the grid (LYD-257).
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("8");
    await page.keyboard.press("Tab");
    await editorClosed();
    // Tab moved right to Beta's Status: Enter opens the option list, typing creates "Todo".
    await until(
      async () => (await cell("Beta", 2).getAttribute("aria-selected")) === "true",
      3000,
      "Tab moved",
    );
    await page.keyboard.press("Enter");
    await page.getByRole("combobox", { name: "Status" }).fill("Todo");
    await page.keyboard.press("Enter");
    await until(
      async () => (await cell("Beta", 2).textContent())?.trim() === "Todo",
      3000,
      "Beta Todo",
    );
    expect(await value(id, "Beta", "Points")).toBe(8);

    // Copy Alpha's points and paste into Gamma (TSV clipboard events on the grid).
    // A plain click edits a cell; Cmd/Ctrl+click only selects it.
    await cell("Alpha", 1).click({ modifiers: ["ControlOrMeta"] });
    const copied = await grid().evaluate((el) => {
      const data = new DataTransfer();
      el.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return data.getData("text/plain");
    });
    expect(copied).toBe("5");
    await cell("Gamma", 1).click({ modifiers: ["ControlOrMeta"] });
    await grid().evaluate((el, text) => {
      const data = new DataTransfer();
      data.setData("text/plain", text);
      el.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, "5\tTodo");
    await until(async () => (await value(id, "Gamma", "Status")) === "Todo", 3000, "paste");
    expect(await value(id, "Gamma", "Points")).toBe(5);
    // The paste was one step.
    await undo();
    await until(async () => (await value(id, "Gamma", "Points")) === null, 3000, "undo paste");
    expect(await value(id, "Gamma", "Status")).toBeNull();
    await redo();
    await until(async () => (await value(id, "Gamma", "Points")) === 5, 3000, "redo paste");

    // Delete clears the selected cells; undo restores.
    await cell("Alpha", 1).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("Delete");
    await until(async () => (await value(id, "Alpha", "Points")) === null, 3000, "cleared");
    await undo();
    await until(async () => (await value(id, "Alpha", "Points")) === 5, 3000, "restored");

    // Select two rows and delete them in one step.
    await rowNamed("Alpha").getByRole("checkbox").click({ force: true });
    await rowNamed("Beta").getByRole("checkbox").click({ force: true });
    await expect(page.getByTestId("selected-count").textContent()).resolves.toBe("2 selected");
    await page
      .getByRole("toolbar", { name: "Selected rows" })
      .getByRole("button", { name: "Delete" })
      .click();
    await until(
      async () => (await rowNamed("Alpha").count()) === 0 && (await rowNamed("Beta").count()) === 0,
      3000,
      "deleted",
    );
    await undo();
    await rowNamed("Alpha").waitFor();
    await rowNamed("Beta").waitFor();

    // Reload: everything is still there.
    await page.reload();
    await page.getByTestId("app-shell").waitFor();
    await database().waitFor();
    await rowNamed("Gamma").waitFor();
    const headers = (await texts(grid().getByRole("columnheader"))).join("|");
    expect(headers).toContain("Points");
    expect(headers).toContain("Status");
    expect(await value(id, "Beta", "Points")).toBe(8);
  });
});

describe("spreadsheet gestures", () => {
  // Eight rows and 18 columns (wider than the window), opened as a page. The first property, `c0`,
  // is a number column whose values are no series, so a fill shows.
  const NUMBERS = [3, 7, 100, 200, 300, 400, 500, 600];
  async function openSheet(): Promise<string> {
    const id = await api<string>(
      `async (host, numbers) => {
        const workspaceId = host.app.workspace.workspaceId;
        const types = ["number", "text", "select", "checkbox", "date", "url"];
        let id = "";
        await host.backend.transaction(
          "Seed sheet",
          async (ops) => {
            id = (await ops.database.create({ workspaceId, parentId: null, title: "Sheet" })).database.id;
            for (let i = 0; i < 18; i++) {
              const type = types[i % types.length];
              await ops.database.addProperty({
                databaseId: id,
                name: type + " " + i,
                key: "c" + i,
                type,
                config: type === "select" ? { options: [{ name: "red" }, { name: "blue" }] } : {},
              });
            }
            for (const [i, c0] of numbers.entries())
              await ops.doc.create({ workspaceId, parentId: id, title: "Row " + (i + 1), properties: { c0, c1: "text " + i } });
          },
          { history: false },
        );
        host.app.openDoc(id);
        return id;
      }`,
      NUMBERS,
    );
    await grid()
      .locator("[role=row][data-row-id]")
      .nth(NUMBERS.length - 1)
      .waitFor();
    return id;
  }

  const gridCell = (rowIndex: number, col: number) =>
    grid().locator("[role=row][data-row-id]").nth(rowIndex).locator(`[data-cell][data-c="${col}"]`);

  // A collection's table scrolls with its page.
  async function scrollGridTo(left: number) {
    await grid().evaluate((el, left) => el.closest("[data-scroll-root]")!.scrollTo(left, 0), left);
    await until(
      () =>
        grid().evaluate(
          (el, left) => Math.abs(el.closest("[data-scroll-root]")!.scrollLeft - left) < 1,
          left,
        ),
      3000,
      `scrolled to ${left}`,
    );
    // The frame that lays out the newly visible cells.
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
    );
  }

  test("the table starts at the page's text column and bleeds left when scrolled", async () => {
    await openSheet();
    const measure = () =>
      page.evaluate(() => {
        const tab = document.querySelector("[data-testid=tab-view][data-focused]")!;
        const title = [...tab.querySelectorAll<HTMLElement>("[aria-label=Title]")].find(
          (el) => el.getBoundingClientRect().width > 0,
        )!;
        const style = getComputedStyle(title);
        const titleLeft =
          title.getBoundingClientRect().left +
          parseFloat(style.paddingLeft) +
          parseFloat(style.borderLeftWidth);
        const grid = tab.querySelector<HTMLElement>("[role=grid]")!;
        const name = grid.querySelector<HTMLElement>("[role=row][data-row-id] [data-row-title]")!;
        const cells = [
          ...grid.querySelectorAll<HTMLElement>("[role=row][data-row-id] [data-cell]"),
        ].filter((c) => Number(c.dataset.c) > 0);
        return {
          titleLeft,
          gridLeft: grid.getBoundingClientRect().left,
          nameLeft: name.getBoundingClientRect().left,
          minCellLeft: Math.min(...cells.map((c) => c.getBoundingClientRect().left)),
        };
      });
    await scrollGridTo(0);
    // The page's head settles into place after it opens: the title at rest over four frames.
    await until(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const title = [
                ...document.querySelectorAll<HTMLElement>(
                  "[data-testid=tab-view][data-focused] [aria-label=Title]",
                ),
              ].find((el) => el.getBoundingClientRect().width > 0)!;
              const lefts: number[] = [];
              const step = () => {
                lefts.push(title.getBoundingClientRect().left);
                if (lefts.length < 4) requestAnimationFrame(step);
                else resolve(lefts.every((left) => left === lefts[0]));
              };
              requestAnimationFrame(step);
            }),
        ),
      3000,
      "title at rest",
    );
    const before = await measure();
    await scrollGridTo(600);
    const after = await measure();
    // The table spans the page; names line up with the title; scrolled, cells pass it.
    // (A collection's page is full width: the title is 3rem in, the table's gutter before it.)
    expect(before.gridLeft).toBeLessThan(before.titleLeft - 40);
    expect(Math.abs(before.nameLeft - before.titleLeft)).toBeLessThan(5);
    expect(after.minCellLeft).toBeLessThan(after.titleLeft);
  });

  test("fill series, X picks rows, ranges copy as TSV and HTML", async () => {
    const id = await openSheet();
    const numbers = () =>
      api<number[]>(
        `async (host, id) => (await host.backend.query("database.view", { databaseId: id, window: { offset: 0, limit: 5 } }))
          .filter((i) => i.kind === "row")
          .map((i) => i.row.properties.c0)`,
        id,
      );
    const before = await numbers();
    expect(before).toEqual(NUMBERS.slice(0, 5));
    // Rows 0-1 of the number column, then drag the fill handle down to row 4.
    await gridCell(0, 1).click({ modifiers: ["ControlOrMeta"] });
    await gridCell(1, 1).click({ modifiers: ["Shift"] });
    const handle = grid().locator("[data-fill-handle]");
    const from = (await handle.boundingBox())!;
    const to = (await gridCell(4, 1).boundingBox())!;
    await page.mouse.move(from.x + 3, from.y + 3);
    await page.mouse.down();
    await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 6 });
    await page.mouse.up();
    const filled = JSON.stringify([3, 7, 11, 15, 19]);
    await until(async () => JSON.stringify(await numbers()) === filled, 3000, "filled");
    // One undo step.
    await undo();
    await until(
      async () => JSON.stringify(await numbers()) === JSON.stringify(before),
      3000,
      "fill undone",
    );

    // X picks the highlighted row, Shift+X extends; Escape steps back out.
    await gridCell(2, 1).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("x");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+X");
    await page.getByTestId("selected-count").filter({ hasText: "3 selected" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("selected-count").waitFor({ state: "detached" });

    // A 2 × 2 range copies as TSV and as an HTML table.
    await gridCell(0, 1).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowRight");
    const copied = await grid().evaluate((el) => {
      const data = new DataTransfer();
      el.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      return { text: data.getData("text/plain"), html: data.getData("text/html") };
    });
    expect(copied.text).toBe("3\ttext 0\n7\ttext 1");
    expect(copied.html).toContain("<table>");
  });

  test("resize and move a column, drag a row", async () => {
    await openSheet();
    const headers = () =>
      grid()
        .locator("[role=columnheader][data-property-id]")
        .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? ""));
    const header = (n: number) => grid().locator("[role=columnheader][data-property-id]").nth(n);
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await page.mouse.up();
    };
    // Resize: the column is 60 px wider once released.
    const box = (await header(1).boundingBox())!;
    await drag(
      { x: box.x + box.width - 2, y: box.y + 10 },
      { x: box.x + box.width + 58, y: box.y + 10 },
    );
    await until(
      async () => Math.round((await header(1).boundingBox())!.width) === Math.round(box.width) + 60,
      3000,
      "resized",
    );
    // Move column 1 after column 3.
    const order = await headers();
    const a = (await header(1).boundingBox())!;
    const c = (await header(3).boundingBox())!;
    await drag({ x: a.x + 30, y: a.y + 15 }, { x: c.x + c.width - 20, y: c.y + 15 });
    const moved = JSON.stringify([order[2], order[3], order[1]]);
    await until(
      async () => JSON.stringify((await headers()).slice(1, 4)) === moved,
      3000,
      "column moved",
    );
    // Drag the first row below the third (manual order), then undo.
    const rows = () => grid().locator("[role=row][data-row-id]");
    const first = (await rows().nth(0).getAttribute("data-row-id"))!;
    await rows().nth(0).hover();
    const handle = (await rows().nth(0).locator("[data-drag-handle]").boundingBox())!;
    const third = (await rows().nth(2).boundingBox())!;
    await drag(
      { x: handle.x + 3, y: handle.y + 5 },
      { x: handle.x + 3, y: third.y + third.height * 0.75 },
    );
    await grid()
      .locator(`[role=row][data-row-id="${first}"][data-r="2"]`)
      .waitFor({ timeout: 3000 });
    await undo();
    await grid()
      .locator(`[role=row][data-row-id="${first}"][data-r="0"]`)
      .waitFor({ timeout: 3000 });
    // Personal view changes back to the saved view.
    await page.getByTestId("view-edited").getByRole("button", { name: "Reset" }).click();
    await until(
      async () => JSON.stringify(await headers()) === JSON.stringify(order),
      3000,
      "view reset",
    );
  });
});

describe("views", () => {
  test("filter, sort, group, board drag, calendar move, undo/redo, persisted", async () => {
    const id = await createDatabase();
    await addProperty("Points", "# Number");
    await addProperty("Status", "◉ Select");
    await addProperty("Due", "▦ Date");
    for (const title of ["Alpha", "Beta", "Gamma"]) await addRow(title);
    const props = await api<Record<string, string>>(
      `async (host, id) => Object.fromEntries((await host.backend.query("database.get", { id }))[0].properties.map((p) => [p.name, p.id]))`,
      id,
    );
    const today = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    const rowIds = await api<Record<string, string>>(
      `async (host, id) => Object.fromEntries((await host.backend.query("database.view", { databaseId: id })).filter((i) => i.kind === "row").map((i) => [i.row.title, i.row.id]))`,
      id,
    );
    await api(
      `(host, { id, props, rowIds, today }) => host.backend.ops.database.setValues({ databaseId: id, updates: [
        { rowId: rowIds.Alpha, set: { [props.Points]: 3, [props.Status]: "Todo", [props.Due]: today } },
        { rowId: rowIds.Beta, set: { [props.Points]: 9, [props.Status]: "Done", [props.Due]: today } },
        { rowId: rowIds.Gamma, set: { [props.Points]: 6 } },
      ] })`,
      { id, props, rowIds, today },
    );
    await until(async () => (await cell("Beta", 1).textContent())?.trim() === "9", 3000, "values");

    // Filter: Points > 5, as a chip that reads as a sentence.
    await addNumberFilter("Points", ">", "5");
    await until(async () => (await rowNamed("Alpha").count()) === 0, 3000, "filtered");
    expect(await texts(database().getByTestId("filter-chip"))).toEqual([
      expect.stringContaining("Points>5"),
    ]);
    await rowNamed("Beta").waitFor();
    await rowNamed("Gamma").waitFor();
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-filter.png" });

    // Sort by Points descending.
    await database().getByRole("button", { name: "Display", exact: true }).click();
    await page.getByTestId("sort-menu").getByRole("button", { name: "+ Add sort" }).click();
    const sortMenu = page.getByTestId("sort-menu");
    await sortMenu.getByRole("button", { name: /Sort by/ }).click();
    await page.getByRole("option", { name: "Points", exact: true }).click();
    await sortMenu.getByRole("button", { name: /Direction/ }).click();
    await page.getByRole("option", { name: "Descending", exact: true }).click();
    await closePopover();
    await until(
      async () =>
        (await texts(grid().locator("[role=row][data-row-id] [data-row-title]"))).join(",") ===
        "Beta,Gamma",
      3000,
      "sorted",
    );

    // The sorted column shows it in its header.
    const sorted = () => grid().locator('[role=columnheader][aria-sort="descending"]');
    await sorted().filter({ hasText: "Points" }).waitFor();

    // Remove the sort again (in Display); the order is manual.
    await database().getByRole("button", { name: "Display", exact: true }).click();
    await page.getByTestId("sort-menu").getByRole("button", { name: "Remove sort" }).click();
    await closePopover();
    await until(async () => (await sorted().count()) === 0, 3000, "sort removed");

    // Group by Status.
    await database().getByRole("button", { name: "Display", exact: true }).click();
    await page
      .getByTestId("group-menu")
      .getByRole("button", { name: /Group by/ })
      .click();
    await page.getByRole("option", { name: "Status", exact: true }).click();
    await closePopover();
    await grid().locator("[data-group]").first().waitFor();
    expect((await texts(grid().locator("[data-group]"))).some((t) => t.includes("Done"))).toBe(
      true,
    );

    // A board view, columns by Status; drag Gamma (no status) to Todo.
    await database().getByRole("button", { name: "Add a view" }).click();
    await page
      .getByRole("dialog", { name: "Add a view" })
      .getByRole("button", { name: "Board" })
      .click();
    await until(async () => (await page.getByRole("dialog").count()) === 0, 3000, "menu closed");
    const board = database().getByTestId("board-view");
    await board.waitFor();
    const todo = board.getByRole("group", { name: "Todo column" });
    const none = board.getByRole("group", { name: "No Status column" });
    await none.locator("[data-card]").filter({ hasText: "Gamma" }).waitFor();
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-board.png" });
    await none.locator("[data-card]").filter({ hasText: "Gamma" }).dragTo(todo);
    await todo.locator("[data-card]").filter({ hasText: "Gamma" }).waitFor();
    await until(
      async () => (await value(id, "Gamma", "Status")) === "Todo",
      3000,
      "moved on board",
    );
    await undo();
    await until(
      async () => (await value(id, "Gamma", "Status")) === null,
      3000,
      "board move undone",
    );
    await none.locator("[data-card]").filter({ hasText: "Gamma" }).waitFor();
    await redo();
    await until(
      async () => (await value(id, "Gamma", "Status")) === "Todo",
      3000,
      "board move redone",
    );

    // Columns: drag Done's header before Todo, hide Todo from its menu, show it again in Display.
    const columnNames = () =>
      board
        .locator("[data-group]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")).join(", "));
    await until(async () => (await columnNames()) === "Todo column, Done column", 3000, "columns");
    const done = board.getByRole("group", { name: "Done column" });
    await done
      .getByText("Done", { exact: true })
      .dragTo(todo, { targetPosition: { x: 10, y: 10 } });
    await until(
      async () => (await columnNames()) === "Done column, Todo column",
      3000,
      "column moved",
    );
    await todo.hover();
    await todo.getByRole("button", { name: "Options for Todo" }).click();
    await page.getByRole("menuitem", { name: "Hide column" }).click();
    await until(async () => (await columnNames()) === "Done column", 3000, "column hidden");
    await database().getByRole("button", { name: "Display", exact: true }).click();
    const groupMenu = page.getByTestId("group-menu");
    expect(await groupMenu.getByRole("button", { name: /Group order/ }).textContent()).toContain(
      "Manual",
    );
    await groupMenu.getByRole("switch", { name: "Show Todo" }).click({ force: true });
    await closePopover();
    await until(
      async () => (await columnNames()) === "Done column, Todo column",
      3000,
      "column shown",
    );

    // A calendar view: drag Alpha from today to tomorrow-ish (another day in the grid).
    await database().getByRole("button", { name: "Add a view" }).click();
    await page
      .getByRole("dialog", { name: "Add a view" })
      .getByRole("button", { name: "Calendar" })
      .click();
    await until(async () => (await page.getByRole("dialog").count()) === 0, 3000, "menu closed");
    const calendar = database().getByTestId("calendar-view");
    await calendar.waitFor();
    const todayCell = calendar.locator(`[data-day="${today}"]`);
    await todayCell.locator("[data-event]").filter({ hasText: "Alpha" }).waitFor();
    const target = await page.evaluate((day) => {
      const d = new Date(`${day}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + (d.getUTCDay() === 0 ? -1 : 1));
      return d.toISOString().slice(0, 10);
    }, today);
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-calendar.png" });
    await todayCell
      .locator("[data-event]")
      .filter({ hasText: "Alpha" })
      .dragTo(calendar.locator(`[data-day="${target}"]`));
    await until(async () => (await value(id, "Alpha", "Due")) === target, 3000, "calendar move");
    await undo();
    await until(
      async () => (await value(id, "Alpha", "Due")) === today,
      3000,
      "calendar move undone",
    );

    // The views persist.
    await page.reload();
    await page.getByTestId("app-shell").waitFor();
    await database().waitFor();
    expect(await texts(database().getByRole("tab"))).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Board"),
        expect.stringContaining("Calendar"),
      ]),
    );
  });
});

describe("personal view changes", () => {
  test("filters are personal until saved: Edited, Reset, Save for everyone as one undo step", async () => {
    const id = await createDatabase();
    await addProperty("Points", "# Number");
    for (const title of ["Alpha", "Beta"]) await addRow(title);
    const props = await api<Record<string, string>>(
      `async (host, id) => Object.fromEntries((await host.backend.query("database.get", { id }))[0].properties.map((p) => [p.name, p.id]))`,
      id,
    );
    const rowIds = await api<Record<string, string>>(
      `async (host, id) => Object.fromEntries((await host.backend.query("database.view", { databaseId: id })).filter((i) => i.kind === "row").map((i) => [i.row.title, i.row.id]))`,
      id,
    );
    await api(
      `(host, { id, props, rowIds }) => host.backend.ops.database.setValues({ databaseId: id, updates: [
        { rowId: rowIds.Alpha, set: { [props.Points]: 3 } },
        { rowId: rowIds.Beta, set: { [props.Points]: 9 } },
      ] })`,
      { id, props, rowIds },
    );
    const edited = () => database().getByTestId("view-edited");

    // `F` opens "add filter" when the view has focus.
    await database().focus();
    await page.keyboard.press("f");
    await page.getByTestId("filter-menu").waitFor();
    await closePopover();

    // A filter changes what this device shows, not the saved view.
    await addNumberFilter("Points", ">", "5");
    await until(async () => (await rowNamed("Alpha").count()) === 0, 3000, "filtered");
    await edited().waitFor();
    expect((await savedView(id)).config.filter).toBeNull();

    // It survives a reload (kept on this device).
    await page.waitForTimeout(300);
    await page.reload();
    await page.getByTestId("app-shell").waitFor();
    await database().waitFor();
    await edited().waitFor();
    await rowNamed("Beta").waitFor();
    expect(await rowNamed("Alpha").count()).toBe(0);

    // Reset drops it.
    await edited().getByRole("button", { name: "Reset" }).click();
    await rowNamed("Alpha").waitFor();
    expect(await edited().count()).toBe(0);
    expect(await database().getByTestId("filter-chip").count()).toBe(0);

    // Save for everyone: one operation on the saved view, then nothing is "Edited".
    await addNumberFilter("Points", ">", "5");
    await edited().getByRole("button", { name: "Save for everyone" }).click();
    await until(async () => (await savedView(id)).config.filter !== null, 3000, "saved");
    await until(async () => (await edited().count()) === 0, 3000, "no longer edited");
    await until(async () => (await rowNamed("Alpha").count()) === 0, 3000, "still filtered");
    // One undo step brings the saved view back.
    await undo();
    await until(async () => (await savedView(id)).config.filter === null, 3000, "save undone");
    await rowNamed("Alpha").waitFor();

    // Sorting is personal too.
    await database().getByRole("button", { name: "Display", exact: true }).click();
    await page.getByTestId("sort-menu").getByRole("button", { name: "+ Add sort" }).click();
    await closePopover();
    await grid().locator("[role=columnheader][aria-sort]").waitFor();
    await edited().waitFor();
    expect((await savedView(id)).config.sorts).toEqual([]);
  });
});

async function pasteText(text: string) {
  await grid().evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, text);
}

async function pageCount(databaseId: string) {
  return api<number>(
    `async (host, databaseId) => (await host.backend.query("database.view", {
      databaseId,
      view: { config: { filter: null, groupBy: null } },
      window: { limit: 1000 },
    })).filter((i) => i.kind === "row").length`,
    databaseId,
  );
}

describe("spreadsheet in and out", () => {
  test("a table pasted into a new collection builds it; a longer paste adds pages; one step each", async () => {
    const id = await newCollection();
    // A paste before the first result is in has no cell to go to.
    await grid().and(page.locator("[aria-busy=false]")).waitFor();
    await grid().focus();
    await pasteText(
      "Name\tPoints\tStatus\tDue\n" +
        "Ada\t3\tTodo\t2026-11-13\n" +
        "Grace\t5\tDone\t2026-11-14\n" +
        "Linus\t2\tTodo\t2026-11-15\n" +
        "Ken\t1\tDone\t2026-11-16",
    );
    await rowNamed("Ken").waitFor();
    const headers = (await texts(grid().getByRole("columnheader"))).join("|");
    for (const name of ["Name", "Points", "Status", "Due"]) expect(headers).toContain(name);
    expect(await value(id, "Ada", "Points")).toBe(3);
    expect(await value(id, "Grace", "Status")).toBe("Done");
    expect(await value(id, "Linus", "Due")).toBe("2026-11-15");
    const types = await api<string[]>(
      `async (host, id) => (await host.backend.query("database.get", { id }))[0].properties.map((p) => p.type)`,
      id,
    );
    expect(types).toEqual(["title", "number", "select", "date"]);
    await undo();
    await until(async () => (await pageCount(id)) === 0, 3000, "undo build");
    await redo();
    await until(async () => (await pageCount(id)) === 4, 3000, "redo build");

    // From Ken's title down: Ken stays, two new pages with typed values.
    await rowNamed("Ken").waitFor();
    await cell("Ken", 0).click({ modifiers: ["ControlOrMeta"] });
    await pasteText("Ken\t1\nMaya\t8\tTodo\nOla\t$4\tNew");
    await rowNamed("Ola").waitFor();
    expect(await value(id, "Maya", "Points")).toBe(8);
    expect(await value(id, "Ola", "Points")).toBe(4);
    expect(await value(id, "Ola", "Status")).toBe("New");
    expect(await pageCount(id)).toBe(6);
    await undo();
    await until(async () => (await pageCount(id)) === 4, 3000, "undo paste");
    await redo();
    await until(async () => (await pageCount(id)) === 6, 3000, "redo paste");

    // The view's menu: Export as CSV downloads every page of the view.
    await database().getByRole("tab", { selected: true }).click();
    const downloading = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export as CSV" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^Untitled collection - .+\.csv$/);
    const bytes = await Bun.file((await download.path())!).bytes();
    // A BOM first, so Excel reads it as UTF-8 (`text()` would drop it).
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const csv = new TextDecoder().decode(bytes);
    expect(csv.startsWith("Name,Points,Status,Due\r\n")).toBe(true);
    expect(csv).toContain("Ola,4,New,\r\n");
    expect(csv.trim().split("\r\n")).toHaveLength(7);
  });

  test("Import CSV as collection… makes a collection from a file and opens it", async () => {
    await blur();
    await page.keyboard.press(`${MOD}+k`);
    const box = page.getByRole("combobox", { name: "Command palette" });
    await box.fill("import csv");
    await page.getByRole("option", { name: /Import CSV as collection/ }).waitFor();
    const choosing = page.waitForEvent("filechooser");
    await box.press("Enter");
    const chooser = await choosing;
    await chooser.setFiles({
      name: "Book log.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        '﻿Title;Pages;Read;Link\r\n"Dune; the novel";412;yes;https://example.com/dune\r\n' +
          "Emma;474;no;https://example.com/emma\r\n",
      ),
    });
    await database().waitFor();
    await rowNamed("Dune; the novel").waitFor();
    const id = (await database().getAttribute("data-database-id"))!;
    expect(await focused().getByRole("textbox", { name: "Title" }).inputValue()).toBe("Book log");
    expect(await value(id, "Emma", "Pages")).toBe(474);
    expect(await value(id, "Dune; the novel", "Read")).toBe(true);
    expect(await value(id, "Emma", "Link")).toBe("https://example.com/emma");
  });
});

describe("one way in", () => {
  test("New collection, View of a collection… and Collection; open as page", async () => {
    // The palette's "New collection": a top-level collection, opened.
    const first = await newCollection();

    // "View of a collection…" shows an existing one here, picked by name.
    await newPage("Hub");
    await slash(/^View of a collection/);
    const picker = page.getByRole("dialog", { name: "Show a collection here" });
    await picker.waitFor();
    await picker.getByRole("option", { name: "Untitled collection", exact: true }).click();
    const shown = focused().getByTestId("inline-database").getByTestId("database");
    await shown.waitFor();
    expect(await shown.getAttribute("data-database-id")).toBe(first);

    // "Collection" makes a new one under this page and shows it here.
    await newPage("Notes");
    await slash(/^Collection(?! from)/);
    const inline = focused().getByTestId("inline-database");
    await inline.getByTestId("database").waitFor();
    const second = await inline.getByTestId("database").getAttribute("data-database-id");
    expect(second).not.toBe(first);
    const parentId = await api<string | null>(
      `async (host, id) => (await host.backend.query("doc.get", { id }))[0].document.parentId`,
      second,
    );
    expect(parentId).toBe(await api<string>(`(host) => host.app.activeTab().path.slice(3)`));

    // Open as page: the collection's own page, full width, with a description from its menu.
    await inline.getByRole("link", { name: /^Open as page/ }).click();
    await until(
      async () => (await database().getAttribute("data-database-id")) === second,
      3000,
      "opened as a page",
    );
    await focused().locator("[data-testid=doc-view][data-collection][data-full-width]").waitFor();
    expect(await focused().getByTestId("collection-description").isVisible()).toBe(false);
    await focused().getByRole("button", { name: "Page options" }).click();
    await page.getByRole("menuitem", { name: "Edit description" }).click();
    await until(
      () => focused().getByTestId("collection-description").isVisible(),
      3000,
      "description opened",
    );
  });

  // Collections are made as collections: the UI never turns a page into one or back. Agents and the
  // API still can (`database.create { documentId }`, `database.delete`), and the open page follows.
  test("a page an agent turns into a collection and back keeps its text", async () => {
    await newPage("Reading list");
    await page.keyboard.type("Books to read this year", { delay: 5 });
    const docId = await api<string>(`(host) => host.app.activeTab().path.slice(3)`);
    await api(
      `(host, parentId) => host.backend.ops.doc.create({ workspaceId: host.backend.info.workspaceId, parentId, title: "Dune" })`,
      docId,
    );
    await page.waitForTimeout(600);
    // Nothing in the page's menu turns it into a collection; it only makes a new one inside.
    await focused().getByRole("button", { name: "Page options" }).click();
    await page.getByRole("menu").waitFor();
    expect(await texts(page.getByRole("menuitem", { name: /collection/i }))).toEqual([
      "New collection inside",
    ]);
    await page.keyboard.press("Escape");

    await api(
      `(host, documentId) => host.backend.ops.database.create({ workspaceId: host.backend.info.workspaceId, documentId }, { scope: host.app.historyScope() })`,
      docId,
    );
    await database().waitFor();
    await rowNamed("Dune").waitFor();
    await focused()
      .getByTestId("collection-description")
      .getByText("Books to read this year")
      .waitFor();
    // Nor back into a page.
    await focused().getByRole("button", { name: "Page options" }).click();
    await page.getByRole("menu").waitFor();
    expect(await page.getByRole("menuitem", { name: /into page/i }).count()).toBe(0);
    await page.keyboard.press("Escape");

    await api(
      `(host, id) => host.backend.ops.database.delete({ id }, { scope: host.app.historyScope() })`,
      docId,
    );
    await until(async () => (await database().count()) === 0, 3000, "a page again");
    await focused().locator("[data-doc-content]").getByText("Books to read this year").waitFor();
  });
});

describe("the collection page's head", () => {
  // The page scrolls as one: the title and description leave with the rows, the bar of views is
  // pinned, and nothing is resized on the way (a resized scroller makes the scrollbar jump).
  test("scrolls away with the rows; the bar of views stays, with the collection's name", async () => {
    const id = await api<string>(
      `async (host) => {
        const ops = host.backend.ops;
        const workspaceId = host.app.workspace.workspaceId;
        const d = await ops.database.create({ workspaceId, parentId: null, title: "Long list" });
        const databaseId = d.database.id;
        const rows = Array.from({ length: 150 }, (_, i) => ({ title: "Item " + String(i + 1).padStart(3, "0") }));
        await ops.database.writeRows({ databaseId, rows });
        await ops.database.createView({ databaseId, name: "Lines", type: "list" });
        await ops.doc.updateBody({ id: databaseId, markdown: "What the list is for." });
        host.app.openDoc(databaseId);
        return databaseId;
      }`,
    );
    await rowNamed("Item 001").waitFor();
    const view = focused().locator(`[data-testid=doc-view][data-doc-id="${id}"]`);
    const scroller = view.locator("[data-scroll-root]");
    const bar = view.getByTestId("views-bar");
    const name = view.locator("[data-testid=folded-title][data-pinned]").getByRole("button");
    await view.getByTestId("collection-description").getByText("What the list is for.").waitFor();
    const sizes = () =>
      scroller.evaluate((el) => ({
        top: el.scrollTop,
        height: el.clientHeight,
        content: el.scrollHeight,
      }));
    const page0 = (await scroller.boundingBox())!;
    const bar0 = (await bar.boundingBox())!;
    const row0 = (await rowNamed("Item 004").boundingBox())!;
    const before = await sizes();
    expect(await name.count()).toBe(0);

    // A small wheel moves the title, the bar and the rows alike, by as much.
    await page.mouse.move(page0.x + 300, page0.y + page0.height - 100);
    await page.mouse.wheel(0, 30);
    await until(async () => (await sizes()).top === 30, 3000, "scrolled");
    expect((await bar.boundingBox())!.y).toBeCloseTo(bar0.y - 30, 0);
    expect((await rowNamed("Item 004").boundingBox())!.y).toBeCloseTo(row0.y - 30, 0);

    // Further down the bar is pinned under the page's, with the collection's name in it.
    await page.mouse.wheel(0, 600);
    await name.filter({ hasText: "Long list" }).waitFor();
    expect((await bar.boundingBox())!.y).toBeCloseTo(page0.y, 0);
    const after = await sizes();
    expect({ ...after, top: 0 }).toEqual({ ...before, top: 0 });

    // The very last page can be scrolled to.
    await page.mouse.wheel(0, 100000);
    await rowNamed("Item 150").waitFor();
    const last = (await rowNamed("Item 150").boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(page0.y + page0.height + 1);

    // Another view starts at its own top, and the bar stays where it is.
    await view.getByRole("tab", { name: "Lines" }).click();
    const line = view.getByRole("listitem").filter({ hasText: "Item 001" });
    await line.waitFor();
    expect((await bar.boundingBox())!.y).toBeCloseTo(page0.y, 0);
    expect((await line.boundingBox())!.y).toBeGreaterThanOrEqual(page0.y + 30);
    // So does a view with less in it than fits.
    await view.getByRole("tab", { name: "Table" }).click();
    await view.getByRole("button", { name: "Search this view" }).click();
    await page.keyboard.type("Item 077");
    await until(
      async () => (await view.locator("[role=row][data-row-id]").count()) === 1,
      3000,
      "searched",
    );
    expect((await bar.boundingBox())!.y).toBeCloseTo(page0.y, 0);
    await page.keyboard.press("Escape");
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-head-pinned.png" });

    // The name in the bar goes back up to the title.
    await name.click();
    await until(async () => (await sizes()).top === 0, 3000, "back at the top");
    expect((await bar.boundingBox())!.y).toBeCloseTo(bar0.y, 0);
    await until(async () => (await name.count()) === 0, 3000, "the name has left the bar");
  });
});

describe("templates and starters", () => {
  const shots = process.env.LYDIE_E2E_SHOTS;
  const shot = async (name: string) => {
    if (!shots) return;
    // The panel's slide and the popovers' entrance.
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(shots, `templates-${name}.png`) });
  };
  const config = (id: string) =>
    api<{ templateIds: string[]; defaultTemplateId?: string }>(
      `async (host, id) => (await host.backend.query("database.get", { id }))[0].database.config`,
      id,
    );
  const newMenu = async () => {
    await database().getByRole("button", { name: "Templates", exact: true }).click();
    return page.getByRole("menu");
  };
  const sheet = () => page.getByTestId("page-sheet");
  const closeSheet = async () => {
    await sheet().getByRole("button", { name: "Close page" }).click();
    await sheet().waitFor({ state: "detached" });
  };

  test("a template is made, used, made the default, and left out of the views", async () => {
    const id = await createDatabase();
    const banner = () => sheet().getByTestId("template-banner");

    // Without templates the menu says what they are and only makes one; it opens with its title
    // ready to name.
    const empty = await newMenu();
    await empty.getByText("Create a reusable page template for this collection.").waitFor();
    await shot("new-menu-empty");
    await empty.getByRole("menuitem", { name: "New template" }).click();
    await banner().getByText("Template for Untitled collection").waitFor();
    const title = sheet().getByLabel("Title", { exact: true });
    await until(
      () => title.evaluate((el) => el === document.activeElement),
      3000,
      "template title focus",
    );
    await title.pressSequentially("Bug report", { delay: 5 });
    await page.keyboard.press("Enter");
    await until(
      () =>
        sheet()
          .locator("[data-doc-content]")
          .evaluate((el) => el.contains(document.activeElement)),
      3000,
      "template body focus",
    );
    await page.keyboard.type("Steps to reproduce", { delay: 5 });
    await page.waitForTimeout(600);
    await shot("banner");
    await banner().getByRole("button", { name: "Done" }).click();
    await sheet().waitFor({ state: "detached" });
    expect((await config(id)).templateIds).toHaveLength(1);
    expect(await grid().locator("[role=row][data-row-id]").count()).toBe(0);

    // A page from it has its text, not its banner.
    const menu = await newMenu();
    await menu.getByRole("menuitem", { name: "Bug report" }).waitFor();
    await shot("new-menu");
    await menu.getByRole("menuitem", { name: "Bug report" }).click();
    await sheet().getByText("Steps to reproduce").waitFor();
    expect(await banner().count()).toBe(0);
    await closeSheet();
    expect(await grid().locator("[role=row][data-row-id]").count()).toBe(1);

    // The default, from "Edit templates…": "New" uses it, "Empty page" does not.
    await (await newMenu()).getByRole("menuitem", { name: "Edit templates…" }).click();
    const list = page.getByTestId("edit-templates");
    await list.getByRole("button", { name: "Options for Bug report" }).click();
    await page.getByRole("menuitem", { name: "Set as default" }).click();
    await list.getByText("Default", { exact: true }).waitFor();
    await shot("edit");
    await list.getByRole("button", { name: "Options for Bug report" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await list.getByRole("button", { name: "Options for Bug report copy" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await list.getByLabel("Template name").fill("Crash");
    await page.keyboard.press("Enter");
    await list.getByRole("button", { name: "Options for Crash" }).waitFor();
    await closePopover();
    await database().getByRole("button", { name: "New", exact: true }).first().click();
    await sheet().getByText("Steps to reproduce").waitFor();
    await closeSheet();
    await (await newMenu()).getByRole("menuitem", { name: "Empty page" }).click();
    await sheet().waitFor();
    await page.waitForTimeout(300);
    expect(await sheet().getByText("Steps to reproduce").count()).toBe(0);
    await closeSheet();

    // Deleting the default clears it; one undo brings back both.
    const before = await config(id);
    await (await newMenu()).getByRole("menuitem", { name: "Edit templates…" }).click();
    await list.getByRole("button", { name: "Options for Bug report" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await until(
      async () =>
        (await list.getByRole("button", { name: "Options for Bug report" }).count()) === 0,
      3000,
      "template deleted",
    );
    expect((await config(id)).defaultTemplateId).toBeUndefined();
    await closePopover();
    await undo();
    await until(
      async () => (await config(id)).defaultTemplateId === before.defaultTemplateId,
      3000,
      "default back",
    );
  });

  test("a template open as a full page goes back to its collection", async () => {
    const id = await createDatabase();
    await (await newMenu()).getByRole("menuitem", { name: "New template" }).click();
    await sheet().getByRole("button", { name: "Open as full page" }).click();
    await sheet().waitFor({ state: "detached" });
    const banner = focused().getByTestId("template-banner");
    await banner.getByRole("button", { name: "Set as default" }).click();
    await banner.getByRole("button", { name: "Default", exact: true }).waitFor();
    await banner.getByRole("button", { name: "Done" }).click();
    await database().waitFor();
    expect(await database().getAttribute("data-database-id")).toBe(id);
  });

  test("every starter makes its collections, in one undo step", async () => {
    const collections = () =>
      api<string[]>(
        `async (host) => (await host.backend.query("database.list", { workspaceId: host.backend.info.workspaceId })).map((d) => d.title)`,
      );
    const cases: [string, string, string[], string[]][] = [
      ["Tasks", "Tasks", ["Tasks"], ["Board", "All tasks", "Calendar"]],
      ["Projects & tasks", "Projects", ["Project tasks", "Projects"], ["All projects", "Board"]],
      ["CRM", "Deals", ["Companies", "Deals"], ["Pipeline", "All deals"]],
      // Getting started has a "Reading list" already.
      ["Reading list", "Reading list 2", ["Reading list 2"], ["Shelf", "All books", "By status"]],
      [
        "Content calendar",
        "Content calendar",
        ["Content calendar"],
        ["Calendar", "Board", "All content"],
      ],
    ];
    const before = await collections();
    for (const [starter, opened, made, views] of cases) {
      await api(`(host) => host.app.runCommand("databases.newFromTemplate")`);
      if (starter === "Tasks") {
        await page.getByRole("dialog", { name: "New collection from template" }).waitFor();
        await shot("starters");
      }
      await pickStarter(starter);
      await titleSelected(opened);
      const tabs = database().getByRole("tab");
      await tabs.first().waitFor();
      expect(await texts(tabs)).toEqual(views);
      expect((await collections()).filter((t) => !before.includes(t)).sort()).toEqual(made);
      await shot(`starter-${starter.toLowerCase().replace(/\W+/g, "-")}`);
      if (starter === "Projects & tasks") {
        // The rollup over the tasks: one of two is done.
        const id = (await database().getAttribute("data-database-id"))!;
        const open = await api<unknown>(
          `async (host, databaseId) => {
            const [def] = await host.backend.query("database.get", { id: databaseId });
            const items = await host.backend.query("database.view", { databaseId });
            const row = items.find((i) => i.kind === "row").row;
            return row.computed[def.properties.find((p) => p.name === "Open tasks").id];
          }`,
          id,
        );
        expect(open).toBe(1);
      }
      await undo();
      await until(
        async () => (await collections()).length === before.length,
        3000,
        `${starter} undone`,
      );
    }
  });
});

describe("inline collections and properties", () => {
  test("an inline collection lives in the page; undo inside it", async () => {
    await newPage("Notes with a table");
    await slash(/^Collection(?! from)/);
    const inline = focused().getByTestId("inline-database");
    await inline.waitFor();
    await inline.getByRole("grid", { name: "Table" }).waitFor();
    // Named by id outside a folder, so a rename right away (before the page is saved) keeps it.
    const id = (await inline
      .locator("[data-database-id]")
      .first()
      .getAttribute("data-database-id"))!;
    expect(await inline.getAttribute("data-target")).toBe(`${id}.base`);
    await api(`(host, id) => host.backend.ops.doc.rename({ id, title: "Reading list" })`, id);
    await inline.getByRole("link", { name: "Reading list", exact: true }).first().waitFor();
    await inline
      .getByRole("grid", { name: "Table" })
      .getByRole("button", { name: "New", exact: true })
      .click();
    const editor = page.getByRole("dialog", { name: /^Edit / }).getByRole("textbox");
    await editor.fill("Inline row");
    await page.keyboard.press("Enter");
    await inline.locator("[role=row][data-row-id]").filter({ hasText: "Inline row" }).waitFor();
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-inline.png" });
    // Focus is back on the grid: Cmd+Z undoes the rename, then the new row.
    await page.keyboard.press(`${MOD}+z`);
    await inline.locator("[role=row][data-row-id]").filter({ hasText: "Untitled" }).waitFor();
    await page.keyboard.press(`${MOD}+z`);
    await until(
      async () => (await inline.locator("[role=row][data-row-id]").count()) === 0,
      3000,
      "row undone",
    );
    // The embed survives a reload (it is Markdown: ![[<id>.base]]), showing the new title.
    await page.waitForTimeout(600);
    await page.reload();
    await page.getByTestId("app-shell").waitFor();
    await focused()
      .getByTestId("inline-database")
      .getByRole("link", { name: "Reading list", exact: true })
      .first()
      .waitFor();
  });

  test("a long table in a page keeps its header while it is on screen", async () => {
    const id = await api<string>(
      `async (host) => {
        const { ops } = host.backend;
        const { workspaceId } = host.backend.info;
        const made = await ops.database.create({ workspaceId, parentId: null, title: "Long table" });
        const databaseId = made.database.id;
        for (let i = 1; i <= 40; i++) await ops.database.createRow({ databaseId, title: "Row " + i });
        const note = await ops.doc.create({ workspaceId, title: "Around a table" });
        const after = Array.from({ length: 40 }, (_, i) => "After " + i).join("\\n\\n");
        await ops.doc.updateBody({ id: note.id, markdown: "Before\\n\\n![[" + databaseId + ".base]]\\n\\n" + after });
        host.app.openDoc(note.id);
        return databaseId;
      }`,
    );
    // By its name: the page being left (Getting started) has a table in it too.
    const table = focused()
      .locator(`[data-testid=inline-database][data-target="${id}.base"]`)
      .getByRole("grid", { name: "Table" });
    await table.locator("[role=row][data-row-id]").first().waitFor();
    const places = () =>
      table.evaluate((el) => {
        const { top } = el.closest("[data-scroll-root]")!.getBoundingClientRect();
        const header = el.querySelector("[aria-rowindex='1']")!.getBoundingClientRect();
        return { header: header.top - top, top: el.getBoundingClientRect().top - top };
      });
    type Places = Awaited<ReturnType<typeof places>>;
    const scrolledTo = (into: number, label: string, ok: (now: Places) => boolean) =>
      until(
        async () => {
          await table.evaluate((el, into) => {
            const root = el.closest("[data-scroll-root]")!;
            const by = el.getBoundingClientRect().top - root.getBoundingClientRect().top + into;
            if (Math.abs(by) > 1) root.scrollTop += by;
          }, into);
          const now = await places();
          return Math.abs(now.top + into) <= 1 && ok(now);
        },
        10_000,
        label,
      );
    const onTable = ({ header, top }: Places) => Math.abs(header - top) <= 1;

    await until(
      async () => {
        const now = await places();
        return now.top > 50 && onTable(now);
      },
      10_000,
      "the header on its table",
    );
    await scrolledTo(400, "the header at the top", ({ header }) => Math.abs(header) <= 1);
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-pinned.png" });
    // Pressed where it is now, over rows that are under it.
    await table.getByRole("button", { name: "Name property" }).click();
    await page.getByRole("dialog").first().waitFor();
    await page.keyboard.press("Escape");

    // Past the table it leaves with the last row.
    const height = (await table.boundingBox())!.height;
    await scrolledTo(height + 100, "the header gone", ({ header }) => header < -100);
    await scrolledTo(-100, "the header back on its table", onTable);
  });

  test("a view is mounted once as its page opens, in a page and on its own", async () => {
    await installWorkCounter(page);
    await page.reload();
    await page.waitForFunction(() => Boolean((window as any).__lydie?.host));
    const ids = await api<{ pages: string[]; other: string }>(
      `async (host) => {
        const { ops } = host.backend;
        const { workspaceId } = host.backend.info;
        const made = await ops.database.create({ workspaceId, parentId: null, title: "Things" });
        const databaseId = made.database.id;
        const types = ["board", "list", "calendar", "chart"];
        for (const type of types) await ops.database.createView({ databaseId, name: type, type });
        await ops.database.createRow({ databaseId, title: "One" });
        const pages = [databaseId];
        for (const view of ["", ...types.map((type) => "#" + type)]) {
          const note = await ops.doc.create({ workspaceId, title: "Shows" + view });
          await ops.doc.updateBody({ id: note.id, markdown: "![[" + databaseId + ".base" + view + "]]" });
          pages.push(note.id);
        }
        const other = await ops.doc.create({ workspaceId, title: "Elsewhere" });
        return { pages, other: other.id };
      }`,
    );
    await page.evaluate(() => {
      const w = window as any;
      w.mounts = 0;
      const seen = new WeakSet<Element>();
      new MutationObserver((records) => {
        for (const { addedNodes } of records)
          for (const node of addedNodes)
            if (node instanceof Element)
              for (const el of [node, ...node.querySelectorAll("*")])
                if (el.matches("[data-testid=database]") && !seen.has(el)) {
                  seen.add(el);
                  w.mounts++;
                }
      }).observe(document, { childList: true, subtree: true });
    });
    const open = async (id: string) => {
      await api("(host, id) => host.app.openDoc(id)", id);
      await page.locator(`[data-testid=doc-view][data-doc-id="${id}"]`).waitFor();
    };
    const mounts: number[] = [];
    // The first one again at the end: a page opened again is one more.
    for (const id of [...ids.pages, ids.pages[0]!]) {
      await open(ids.other);
      const before = await page.evaluate(() => (window as any).mounts as number);
      await open(id);
      await database().waitFor();
      // Once everything asked for has come to rest.
      await workOf(page, async () => {});
      mounts.push((await page.evaluate(() => (window as any).mounts as number)) - before);
    }
    expect(mounts).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  test("properties panel: a page's frontmatter and a row's schema", async () => {
    // A vault page with frontmatter under a plain parent page that has another sub-page.
    const ids = await api<{ trips: string; lisbon: string }>(
      `async (host) => {
        const ops = host.backend.ops;
        const workspaceId = host.app.workspace.workspaceId;
        const trips = await ops.doc.create({ workspaceId, title: "Trips" });
        const lisbon = await ops.doc.create({ workspaceId, title: "Lisbon", parentId: trips.id });
        const porto = await ops.doc.create({ workspaceId, title: "Porto", parentId: trips.id });
        await ops.doc.setProperties({ id: lisbon.id, set: { Points: 3, Mood: "sunny" } });
        await ops.doc.setProperties({ id: porto.id, set: { Points: 5 } });
        host.app.openDoc(lisbon.id);
        return { trips: trips.id, lisbon: lisbon.id };
      }`,
    );
    const panel = focused().getByTestId("properties");
    // Existing frontmatter stays editable on a page outside a collection.
    await panel.getByRole("button", { name: "Edit Points" }).click();
    await page.getByRole("dialog", { name: "Edit Points" }).getByRole("textbox").fill("4");
    await page.keyboard.press("Enter");
    await panel.getByText("4", { exact: true }).waitFor();
    // "Add property" adds a key to this page alone; Trips stays a page.
    await panel.getByRole("button", { name: "Add property" }).click();
    const form = page.getByRole("dialog", { name: "Add property" });
    await form.getByText("Adds a property to this page only.").waitFor();
    await form.getByRole("button", { name: "Move to a collection…" }).waitFor();
    await form.getByLabel("Property name").fill("Due");
    await form.getByRole("button", { name: "Date", exact: true }).click();
    await form.getByRole("button", { name: "Add property" }).click();
    await panel.getByRole("button", { name: "Due settings" }).waitFor();
    expect(
      await api(
        `async (host, id) => (await host.backend.query("database.get", { id })).length`,
        ids.trips,
      ),
    ).toBe(0);
    await page.screenshot({ path: "/tmp/lydie-databases-e2e-properties.png" });

    // Made a collection by an agent (the API): a key the collection does not list shows under
    // "Not in Trips", one click from joining it (same key: Porto's value shows as it was).
    await api(
      `(host, documentId) => host.backend.ops.database.create({ workspaceId: host.backend.info.workspaceId, documentId })`,
      ids.trips,
    );
    const stray = panel.getByRole("region", { name: "Not in Trips" });
    await stray.getByRole("button", { name: "Points settings" }).waitFor();
    await stray.getByRole("button", { name: "Add Points to collection" }).click();
    await stray.getByRole("button", { name: "Mood settings" }).waitFor();
    await until(
      async () => (await stray.getByRole("button", { name: "Points settings" }).count()) === 0,
      3000,
      "key added to the collection",
    );
    await panel.getByRole("button", { name: "Points settings" }).waitFor();
    expect(await value(ids.trips, "Porto", "Points")).toBe(5);

    // A row made in the table shows its collection's properties.
    await createDatabase();
    await addProperty("Points", "# Number");
    await addRow("Row page");
    await cell("Row page", 0).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press(`${MOD}+Enter`);
    const rowPanel = focused().getByTestId("properties");
    await rowPanel.getByRole("button", { name: "Edit Points" }).click();
    await page.getByRole("dialog", { name: "Edit Points" }).getByRole("textbox").fill("42");
    await page.keyboard.press("Enter");
    await rowPanel.getByText("42").waitFor();
  });
});

describe("options of a select", () => {
  const shots = process.env.LYDIE_E2E_SHOTS ?? tmpdir();
  const titles = async () =>
    (await texts(grid().locator("[role=row][data-row-id] [data-cell][data-c='0']"))).map((t) =>
      t.replace(/[^A-Za-z]/g, ""),
    );
  const order = async (id: string, name: string) =>
    api<string[]>(
      `async (host, { id, name }) => (await host.backend.query("database.get", { id }))[0]
        .properties.find((p) => p.name === name).config.options.map((o) => o.name)`,
      { id, name },
    );
  const inOrder = (id: string, name: string, names: string[]) =>
    until(async () => (await order(id, name)).join() === names.join(), 3000, names.join(" > "));

  test("put in order by hand, renamed (with the filter naming it), deleted; sorting follows", async () => {
    const id = await createDatabase();
    await addProperty("Priority", "◉ Select");
    for (const [title, option] of [
      ["Alpha", "High"],
      ["Beta", "Low"],
      ["Gamma", "Medium"],
    ] as const) {
      await addRow(title);
      await cell(title, 1).click();
      await page.getByRole("combobox", { name: "Priority" }).fill(option);
      await page.keyboard.press("Enter");
      await editorClosed();
    }
    const menu = page.getByTestId("property-menu");
    const open = async (name = "Priority") => {
      await grid()
        .getByRole("button", { name: `${name} property` })
        .click();
      await menu.waitFor();
    };
    await open();
    await menu.getByRole("button", { name: /Sort ascending/ }).click();
    await until(async () => (await titles()).join() === "Alpha,Beta,Gamma", 3000, "as made");

    // Medium dragged above Low: High > Medium > Low, and the rows follow at once.
    await open();
    const row = (name: string) =>
      menu
        .getByRole("listitem")
        .filter({ has: page.getByLabel(`Name of ${name}`, { exact: true }) });
    await row("Medium")
      .getByTestId("option-handle")
      .dragTo(row("Low"), { targetPosition: { x: 60, y: 4 } });
    await inOrder(id, "Priority", ["High", "Medium", "Low"]);
    await until(async () => (await titles()).join() === "Alpha,Gamma,Beta", 3000, "sorted");
    await page.screenshot({ path: join(shots, "options-list.png") });

    // From the keyboard: the button keeps focus, so it can be pressed again.
    await row("Low").getByRole("textbox").focus();
    await menu.getByRole("button", { name: "Move Low up" }).focus();
    await page.keyboard.press("Enter");
    await inOrder(id, "Priority", ["High", "Low", "Medium"]);
    await until(
      async () =>
        (await menu
          .getByRole("listitem")
          .nth(1)
          .locator("button:focus")
          .getAttribute("aria-label", { timeout: 1000 })) === "Move Low up",
      3000,
      "Low moved with its button",
    );
    await page.keyboard.press("Enter");
    await inOrder(id, "Priority", ["Low", "High", "Medium"]);
    // First now, it cannot go further up: its name has the focus, and Escape closes the menu.
    await until(
      () =>
        row("Low")
          .getByRole("textbox")
          .evaluate((el) => el === document.activeElement),
      3000,
      "the name of Low has the focus",
    );
    await page.keyboard.press("Escape");
    await until(async () => (await menu.count()) === 0, 3000, "menu closed by Escape");
    await undo();
    await undo();
    await inOrder(id, "Priority", ["High", "Medium", "Low"]);

    // A personal filter on High, then High becomes Urgent, saved by clicking away.
    await database().getByRole("button", { name: "Filter", exact: true }).click();
    await page
      .getByTestId("filter-menu")
      .getByRole("button", { name: /Priority/ })
      .click();
    await page.getByTestId("filter-value").getByText("High", { exact: true }).click();
    await closePopover();
    await until(async () => (await titles()).join() === "Alpha", 3000, "filtered");
    await open();
    await menu.getByLabel("Name of High").fill("Urgent");
    await page.mouse.click(1200, 800);
    await until(async () => (await value(id, "Alpha", "Priority")) === "Urgent", 3000, "renamed");
    await until(async () => (await menu.count()) === 0, 3000, "menu closed");
    await cell("Alpha", 1).getByText("Urgent").waitFor();
    expect(await titles()).toEqual(["Alpha"]);
    await database().getByTestId("filter-chip").getByText("Urgent").waitFor();

    // The property's own name is saved the same way.
    await open();
    await menu.getByLabel("Property name").fill("Importance");
    await page.mouse.click(1200, 800);
    await grid().getByRole("button", { name: "Importance property" }).waitFor();

    // In the value picker: rename and delete, with the cell still being edited.
    await cell("Alpha", 1).click();
    const editor = page.getByRole("dialog", { name: /^Edit / });
    await editor.getByRole("button", { name: "Edit Urgent" }).click();
    await page.screenshot({ path: join(shots, "options-picker-edit.png") });
    await editor.getByLabel("Name of Urgent").fill("Now");
    await page.keyboard.press("Enter");
    await editor.getByRole("button", { name: "Remove Now" }).waitFor();
    await editor.getByRole("button", { name: "Edit Low" }).click();
    await editor.getByRole("button", { name: "Delete Low" }).click();
    await inOrder(id, "Importance", ["Now", "Medium"]);
    expect(await value(id, "Beta", "Priority")).toBeNull();
    await page.keyboard.press("Escape");
    await editorClosed();
    await undo();
    await until(async () => (await value(id, "Beta", "Priority")) === "Low", 3000, "undone");
  });

  test("a status keeps its groups, and moves between them; the pills' X is inside them", async () => {
    const id = await createDatabase();
    await addProperty("Status", "◐ Status");
    await addProperty("Tags", "☰ Multi-select");
    await addRow("Alpha");
    await grid().getByRole("button", { name: "Status property" }).click();
    const menu = page.getByTestId("property-menu");
    await menu.getByLabel("Add to In progress").fill("In review");
    await page.keyboard.press("Enter");
    await inOrder(id, "Status", ["Not started", "In progress", "In review", "Done"]);
    const started = menu.getByRole("list", { name: "In progress" });
    await menu
      .getByRole("list", { name: "To-do" })
      .getByTestId("option-handle")
      .dragTo(started.getByRole("listitem").last(), { targetPosition: { x: 60, y: 24 } });
    await inOrder(id, "Status", ["In progress", "In review", "Not started", "Done"]);
    await started.getByLabel("Name of Not started").waitFor();
    await page.screenshot({ path: join(shots, "options-status.png") });
    await closePopover();
    await undo();
    await inOrder(id, "Status", ["Not started", "In progress", "In review", "Done"]);

    await cell("Alpha", 2).click();
    for (const tag of ["Medium", "High", "Urgent"]) {
      await page.getByRole("combobox", { name: "Tags" }).fill(tag);
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: `Remove ${tag}` }).waitFor();
    }
    await page.screenshot({ path: join(shots, "options-pills.png") });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.screenshot({ path: join(shots, "options-pills-dark.png") });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await page.getByRole("button", { name: "Remove High" }).click();
    await until(
      async () => String(await value(id, "Alpha", "Tags")) === "Medium,Urgent",
      3000,
      "removed",
    );
    await page.keyboard.press("Escape");
    await editorClosed();

    // The same list from the page's own properties.
    await cell("Alpha", 0).click({ modifiers: ["ControlOrMeta"] });
    await page.keyboard.press(`${MOD}+Enter`);
    const panel = focused().getByTestId("properties");
    await panel.getByRole("button", { name: "Tags settings" }).click();
    const tags = page.getByTestId("option-list");
    await tags.getByLabel("Name of Urgent").fill("Now");
    await page.keyboard.press("Enter");
    await panel.getByText("Now", { exact: true }).waitFor();
    await page.screenshot({ path: join(shots, "options-page.png") });
  });
});

describe("automations and buttons", () => {
  // Pictures of the panel, the editor and a button in the table (LYD-501).
  const shots = process.env.LYDIE_E2E_SHOTS ?? tmpdir();
  const localToday = () =>
    page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });

  async function setStatus(title: string, status: string) {
    await cell(title, 1).click();
    await page.getByRole("combobox", { name: "Status" }).fill(status);
    await page.keyboard.press("Enter");
    await editorClosed();
  }

  async function pick(select: Locator, option: string) {
    await select.click();
    await page.getByRole("option", { name: option, exact: true }).click();
    await until(async () => (await page.getByRole("listbox").count()) === 0, 3000, "list closed");
  }

  test("an automation sets a date when Status becomes Done, undone with it", async () => {
    const id = await createDatabase();
    await addProperty("Status", "◐ Status");
    await addProperty("Completed", "▦ Date");
    for (const title of ["Alpha", "Beta"]) await addRow(title);
    const today = await localToday();

    // From the Status column: "Add automation when this changes" starts one on Status → Done.
    await grid().getByRole("button", { name: "Status property" }).click();
    await page.getByRole("button", { name: "Add automation when this changes" }).click();
    const dialog = page.getByRole("dialog", { name: "Automations" });
    await dialog.getByText("New automation").waitFor();
    const line = dialog.getByTestId("action-value").first();
    await pick(line.getByRole("button", { name: /Property to set/ }), "Completed");
    await pick(line.getByRole("button", { name: /How Completed is set/ }), "Relative to today");
    await dialog.getByLabel("Name").fill("Close when done");
    await expect(dialog.getByTestId("automation-preview").textContent()).resolves.toBe(
      "When Status changes to Done, set Completed to today.",
    );
    await page.screenshot({ path: join(shots, "automations-editor.png") });
    await dialog.getByRole("button", { name: "Create automation" }).click();
    await dialog.getByTestId("automation").waitFor();
    expect(await texts(dialog.getByTestId("automation-summary"))).toEqual([
      "When Status changes to Done, set Completed to today",
    ]);
    await page.screenshot({ path: join(shots, "automations-panel.png") });
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await until(async () => (await dialog.count()) === 0, 3000, "dialog closed");

    // The page's own menu reaches the same list.
    await focused().getByRole("button", { name: "Page options" }).first().click();
    await page.getByRole("menuitem", { name: "Automations…" }).click();
    await dialog.getByTestId("automation").waitFor();
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await until(async () => (await dialog.count()) === 0, 3000, "dialog closed");

    await setStatus("Alpha", "In progress");
    expect(await value(id, "Alpha", "Completed")).toBeNull();
    await setStatus("Alpha", "Done");
    await until(async () => (await value(id, "Alpha", "Completed")) === today, 3000, "date set");
    await cell("Alpha", 2).getByText(/\d{4}/).waitFor();
    // One undo step takes back the change and what the automation did.
    await undo();
    await until(
      async () => (await value(id, "Alpha", "Status")) === "In progress",
      3000,
      "undo status",
    );
    expect(await value(id, "Alpha", "Completed")).toBeNull();
    await redo();
    await until(async () => (await value(id, "Alpha", "Completed")) === today, 3000, "redo");
  });

  test("a button marks a page done; pressing it does not start editing", async () => {
    const id = await createDatabase();
    await addProperty("Status", "◐ Status");
    await addProperty("Completed", "▦ Date");
    for (const title of ["Alpha", "Beta"]) await addRow(title);
    const today = await localToday();
    await api(
      `async (host, id) => {
        const props = (await host.backend.query("database.get", { id }))[0].properties;
        const p = (name) => props.find((x) => x.name === name).id;
        await host.backend.ops.database.update({
          id,
          automations: [{
            id: host.backend.newId(),
            name: "Close when done",
            trigger: { type: "valueChanged", propertyId: p("Status"), to: { op: "eq", value: "Done" } },
            actions: [{ type: "setValues", values: { [p("Completed")]: { today: true } } }],
          }],
        });
      }`,
      id,
    );

    // A new button opens its settings: one action, Status set to Done (its first suggestion).
    await addProperty("Finish", "⚡ Button");
    const dialog = page.getByRole("dialog", { name: "Button" });
    await dialog.getByRole("button", { name: "Add action" }).click();
    await dialog.getByLabel("Label").fill("Mark done");
    await dialog.getByText("Set Status to Done.").waitFor();
    await dialog.getByRole("button", { name: "Save" }).click();
    await until(async () => (await dialog.count()) === 0, 3000, "dialog closed");

    const button = cell("Beta", 3).getByTestId("button-value");
    await until(async () => (await button.textContent())?.trim() === "Mark done", 3000, "label");
    await page.screenshot({ path: join(shots, "automations-button.png") });
    await button.click();
    await until(async () => (await value(id, "Beta", "Status")) === "Done", 3000, "pressed");
    // The button's change set off the automation, in the same step.
    await until(async () => (await value(id, "Beta", "Completed")) === today, 3000, "automation");
    expect(await page.getByRole("dialog", { name: /^Edit / }).count()).toBe(0);
    expect(await value(id, "Alpha", "Status")).toBeNull();
    await undo();
    await until(async () => (await value(id, "Beta", "Status")) === null, 3000, "undo press");
    expect(await value(id, "Beta", "Completed")).toBeNull();
  });
});

describe("summaries", () => {
  test("a column's summary follows an edit to any page, not only the first", async () => {
    const id = await newCollection();
    const points = await api<string>(
      `async (host, { id }) => {
        const ops = host.backend.ops.database;
        const p = await ops.addProperty({ databaseId: id, name: "Points", type: "number" });
        for (const [title, n] of [["A", 1], ["B", 2], ["C", 3]])
          await ops.createRow({ databaseId: id, title, values: { [p.id]: n } });
        const view = (await host.backend.query("database.get", { id }))[0].views[0];
        const f = await ops.addProperty({
          databaseId: id, name: "Double", type: "formula", config: { expression: "Points * 2" },
        });
        await ops.updateView({ id: view.id, config: { summaries: { [p.id]: "Sum", [f.id]: "Sum" } } });
        return p.id;
      }`,
      { id },
    );
    const sum = grid().getByTestId("summary-Points");
    await until(async () => (await sum.textContent()) === "6", 5000, "the sum of 1, 2 and 3");
    // A formula is summarised from the pages, beside the sum the view computed.
    const double = grid().getByTestId("summary-Double");
    await until(async () => (await double.textContent()) === "12", 5000, "the formula's sum");
    await api(
      `async (host, { id, points }) => {
        const items = await host.backend.query("database.view", { databaseId: id, window: { limit: 10 } });
        const b = items.find((i) => i.kind === "row" && i.row.title === "B").row;
        await host.backend.ops.database.setValues({ databaseId: id, rowIds: [b.id], set: { [points]: 20 } });
      }`,
      { id, points },
    );
    await until(async () => (await sum.textContent()) === "24", 5000, "the sum after B is 20");
    await until(async () => (await double.textContent()) === "48", 5000, "the formula's new sum");
  });

  test("a chart's sum counts every page, past the first thousand", async () => {
    const id = await newCollection();
    await api(
      `async (host, { id }) => {
        const ops = host.backend.ops.database;
        const p = await ops.addProperty({ databaseId: id, name: "Points", type: "number" });
        for (let n = 0; n < 1200; n += 600)
          await ops.writeRows({
            databaseId: id,
            rows: Array.from({ length: 600 }, (_, i) => ({ title: "P" + (n + i), values: { [p.id]: 1 } })),
          });
        await ops.createView({
          databaseId: id,
          name: "Total",
          type: "chart",
          config: { layout: { chart: { kind: "number", measure: "sum", measurePropertyId: p.id } } },
        });
      }`,
      { id },
    );
    // The backend sums the pages: the chart reads no window of them.
    await api(
      `async (host) => {
        const live = host.backend.live.bind(host.backend);
        host.windowsRead = 0;
        host.backend.live = (name, params) => {
          if (name === "database.view" && (params.window?.limit ?? 100) > 0) host.windowsRead++;
          return live(name, params);
        };
      }`,
    );
    await database().getByRole("tab", { name: /Total/ }).click();
    const chart = database().getByTestId("chart-view");
    await until(
      async () => ((await chart.textContent()) ?? "").includes("1,200"),
      10_000,
      "a sum of 1,200",
    );
    expect(await api<number>("async (host) => host.windowsRead")).toBe(0);
  });
});

// Limits are a quarter over the work of 2.0.0-alpha.15 and -alpha.16, which was the same.
describe("opening a collection", () => {
  test("its first rows are read while the pointer rests on it, and the table asks for no others", async () => {
    await page.waitForFunction(() => Boolean((window as any).__lydie?.host));
    await page.evaluate(async () => {
      const w = window as any;
      const { backend } = w.__lydie.host;
      const { workspaceId } = backend.info;
      const { database } = await backend.ops.database.create({ workspaceId, title: "Seeds" });
      await backend.ops.database.createRow({ databaseId: database.id, title: "Beans" });
      w.__asked = [];
      const live = backend.live.bind(backend);
      backend.live = (name: string, params: any) => {
        const handle = live(name, params);
        if (name === "database.view" && params.databaseId === database.id)
          w.__asked.push({ key: JSON.stringify(params), handle });
        return handle;
      };
    });
    const asked = () =>
      page.evaluate(() => [...new Set((window as any).__asked.map((a: any) => a.key))].sort());
    await page.getByRole("treeitem").filter({ hasText: "Seeds" }).first().hover();
    await page.waitForFunction(() =>
      (window as any).__asked.some(({ handle }: any) => !handle.getSnapshot().isLoading),
    );
    const ahead = await asked();
    await page.getByRole("treeitem").filter({ hasText: "Seeds" }).first().click();
    await rowNamed("Beans").waitFor();
    expect(await asked()).toEqual(ahead);
  });
});

describe("the work a table of 2,000 pages does", () => {
  test("scrolling, a cell edit and a filter change stay within what they need", async () => {
    await installWorkCounter(page);
    await page.reload();
    await page.waitForFunction(() => Boolean((window as any).__lydie?.host));
    const ids = await seedWork(page, 2000);
    await page.evaluate((id) => (window as any).__lydie.host.app.openDoc(id), ids.database);
    await rowNamed("Row 0").first().waitFor();
    const rowIndex = (i: number) => grid().locator(`[role=row][aria-rowindex="${i}"][data-row-id]`);

    // Before anything scrolls: a window scrolled away from is still live for a second.
    const column = await grid()
      .locator("[role=columnheader][data-property-id]")
      .evaluateAll(
        (headers, id) => headers.findIndex((h) => (h as HTMLElement).dataset.propertyId === id),
        ids.number,
      );
    for (let i = 0; i < 3; i++) {
      const edited = rowIndex(2 + i).locator(`[data-cell][data-c="${column}"]`);
      await edited.click();
      await page.keyboard.type(String(7000 + i));
      await page.getByRole("dialog", { name: /^Edit / }).waitFor();
      // Whether the new value stands in the cell by the first frame after the key.
      const inFrame = edited.evaluate(
        (el, value) =>
          new Promise<boolean>((resolve) =>
            document.addEventListener(
              "keydown",
              () => requestAnimationFrame(() => resolve(el.textContent!.includes(value))),
              { capture: true, once: true },
            ),
          ),
        String(7000 + i),
      );
      const work = await workOf(page, async () => {
        await page.keyboard.press("Enter");
        expect(await inFrame).toBe(true);
      });
      expect(work.cellsChanged).toBe(1);
      expect(work.rowsAdded).toBe(0);
      expect(work.viewQueries).toBe(1);
      expect(work.renders).toBeLessThanOrEqual(310);
    }

    const setFilter = async (value: string | null, count: number) => {
      const filter = value && { type: "condition", propertyId: ids.select, op: "eq", value };
      await api(
        `(host, { id, filter }) => host.backend.ops.database.updateView({ id, config: { filter } })`,
        { id: ids.view, filter },
      );
      await until(
        async () => (await grid().getAttribute("aria-rowcount")) === String(count + 1),
        10_000,
        `${count} pages`,
      );
    };
    for (const [value, count] of [
      ["a", 800],
      ["b", 600],
      ["c", 400],
      ["d", 200],
    ] as const) {
      const work = await workOf(page, () => setFilter(value, count));
      expect(work.viewQueries).toBe(1);
      expect(work.renders).toBeLessThanOrEqual(1_700);
      expect(work.commits).toBeLessThanOrEqual(8);
    }
    await setFilter(null, 2000);

    // 40 steps of 180 px, some five rows each.
    const scrolled = await workOf(page, async () => {
      for (let i = 0; i < 40; i++) {
        await scrollBy(page, 180);
        await rowIndex(2 + Math.floor(((i + 1) * 180) / 34)).waitFor();
      }
    });
    expect(scrolled.rowsAdded).toBeLessThanOrEqual(265);
    expect(scrolled.renders).toBeLessThanOrEqual(11_100);
    expect(scrolled.viewQueries).toBeLessThanOrEqual(3);
    // Making 2,000 pages takes most of a minute on a laptop.
  }, 300_000);
});
