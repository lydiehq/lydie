// Synced blocks in a real browser: making one from the `/` menu and from a selection, copying it
// into another page, editing (and ticking a task) in one copy and seeing the other change,
// arrowing in and out, unsyncing, and an embed of a page inside itself. Run with the links suite:
// `bun run test:e2e:links` (builds first); E2E_URL=http://127.0.0.1:<port>/ runs against a dev
// server.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { BrowserContext, Locator, Page } from "playwright";

import {
  activeEditor,
  activeTitle,
  MOD,
  newProfile,
  openApp,
  startServer,
  treeItem,
  until,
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
    server = await startServer(undefined, process.env.E2E_DIST ?? ".e2e/links");
    url = server.url;
  }
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(async () => {
  context = await newProfile();
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  page = await openApp(context, url);
  errors = watchErrors(page);
});

afterEach(async () => {
  await context?.close();
  expect(errors).toEqual([]);
});

async function shot(name: string) {
  await page.screenshot({ path: `/tmp/lydie-synced-${name}.png` });
}

async function note(title: string, ...lines: string[]) {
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
  for (const [i, line] of lines.entries()) {
    if (i > 0) await page.keyboard.press("Enter");
    await page.keyboard.type(line, { delay: 3 });
  }
  await treeItem(page, title).first().waitFor();
  await page.waitForTimeout(700);
}

const synced = () => activeEditor(page).getByTestId("synced-block");
const inner = (block: Locator) => block.locator("[data-embedded-body] [data-doc-content]").first();

async function caretIn(block: Locator | null) {
  return await page.evaluate(
    (el) => {
      const active = document.activeElement;
      if (!active) return false;
      return el ? el.contains(active) : !active.closest("[data-embedded-body]");
    },
    block ? await block.elementHandle() : null,
  );
}

async function openNote(title: string) {
  await treeItem(page, title).first().click();
  await until(async () => (await activeTitle(page).inputValue()) === title, 3000, title);
}

async function slashSynced() {
  await page.keyboard.type("/synced", { delay: 20 });
  await page
    .getByRole("listbox", { name: "Insert block" })
    .getByRole("option", { name: /Synced block/, selected: true })
    .waitFor();
  await page.keyboard.press("Enter");
}

describe("synced blocks", () => {
  test("a new one from the / menu takes the caret and keeps what is typed in its own page", async () => {
    await note("Weekly", "Before");
    await page.keyboard.press("Enter");
    await slashSynced();
    const block = synced().first();
    await block.waitFor();
    await until(async () => await caretIn(block), 5000, "caret in the synced block");
    await page.keyboard.type("## Checklist", { delay: 5 });
    await page.keyboard.press("Enter");
    await page.keyboard.type("[] Water plants", { delay: 5 });
    await page.waitForTimeout(800);
    await shot("new");
    // Its content is a page of its own under this one.
    await treeItem(page, "Weekly").first().waitFor();
    await openNote("Weekly");
    await block.getByText("Water plants", { exact: true }).waitFor();
    expect(await activeEditor(page).innerText()).toContain("Before");
  });

  test("copy and sync, then a tick in one copy shows in the other", async () => {
    await note("Source", "Intro");
    await page.keyboard.press("Enter");
    await slashSynced();
    const first = synced().first();
    await first.waitFor();
    await until(async () => await caretIn(first), 5000, "caret in the synced block");
    await page.keyboard.type("[] Water plants", { delay: 5 });
    await page.waitForTimeout(800);
    await first.hover();
    await first.getByRole("button", { name: "Copy and sync" }).click();
    await page.getByText("Synced block copied").waitFor();

    await note("Copy", "Above");
    await page.keyboard.press("Enter");
    await page.keyboard.press(`${MOD}+v`);
    const copy = synced().first();
    await copy.getByText("Water plants", { exact: true }).waitFor();
    await page.waitForTimeout(700);

    // Ticking the task in the copy writes to the shared page.
    await copy.getByRole("checkbox").first().click();
    await page.waitForTimeout(800);
    await openNote("Source");
    await until(
      async () => (await synced().first().getByRole("checkbox").first().isChecked()) === true,
      5000,
      "ticked in the original",
    );
    // Both pages are listed where it is used.
    await synced().first().hover();
    await synced()
      .first()
      .getByRole("button", { name: /Editing in 1 other page/ })
      .click();
    await page.getByRole("menuitem", { name: "Copy" }).waitFor();
    await shot("places");
    await page.keyboard.press("Escape");

    // Text typed in the original shows in the copy.
    const original = synced().first();
    await original.getByText("Water plants", { exact: true }).click();
    await until(async () => await caretIn(original), 3000, "caret in the original");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Feed cat", { delay: 5 });
    await original.getByText("Feed cat", { exact: true }).waitFor();
    await page.waitForTimeout(800);
    await openNote("Copy");
    await synced().first().getByText("Feed cat", { exact: true }).waitFor();
  });

  test("arrow keys move the caret in and out of a synced block", async () => {
    await note("Arrows", "Top line");
    await page.keyboard.press("Enter");
    await slashSynced();
    const block = synced().first();
    await block.waitFor();
    await until(async () => await caretIn(block), 5000, "caret in");
    await page.keyboard.type("Inside", { delay: 5 });
    // Out below: a new line after the block, at the end of the page.
    await page.keyboard.press("ArrowDown");
    await until(async () => await caretIn(null), 3000, "caret below");
    await page.keyboard.type("Bottom line", { delay: 5 });
    // Up from below goes back into the block, up again out above it.
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    await until(async () => await caretIn(block), 3000, "caret back in");
    await page.keyboard.press("ArrowUp");
    await until(async () => await caretIn(null), 3000, "caret above");
    await page.keyboard.type("!", { delay: 5 });
    await page.waitForTimeout(700);
    const text = await activeEditor(page).innerText();
    expect(text).toMatch(/Top line!/);
    expect(text).toContain("Bottom line");
    expect(await inner(block).innerText()).toBe("Inside");
  });

  test("turn a selection into a synced block, then unsync a copy", async () => {
    await note("Turned", "keep before", "first line", "second line", "keep after");
    // Select "first line" through "second line".
    const editor = activeEditor(page);
    await editor.getByText("first line").click();
    await editor.evaluate((el) => {
      const [first, second] = [...el.querySelectorAll("p")].slice(1, 3);
      const range = document.createRange();
      range.setStart(first!.firstChild!, 0);
      range.setEnd(second!.firstChild!, second!.textContent!.length);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
    });
    await page.getByRole("button", { name: "Turn into synced block" }).click();
    const block = synced().first();
    await block.getByText("second line").waitFor();
    await page.waitForTimeout(800);
    const outer = await activeEditor(page).evaluate((el) =>
      [...el.children].map((c) =>
        c.querySelector("[data-synced-block]") ? "[synced]" : c.textContent,
      ),
    );
    expect(outer).toEqual(["keep before", "[synced]", "keep after"]);
    await shot("turned");

    // Unsync: the content comes back as ordinary blocks.
    await block.hover();
    await block.getByRole("button", { name: "Synced block options" }).click();
    await page.getByRole("menuitem", { name: "Unsync" }).click();
    await until(async () => (await synced().count()) === 0, 3000, "unsynced");
    const after = await activeEditor(page).evaluate((el) =>
      [...el.children].map((c) => c.textContent),
    );
    expect(after).toEqual(["keep before", "first line", "second line", "keep after"]);
  });

  test("a collection row made from a template shows the template's synced block, editable", async () => {
    const ids = await page.evaluate(async () => {
      const { host } = (window as unknown as { __lydie: { host: any } }).__lydie;
      const ops = host.backend.ops;
      const workspaceId = host.backend.info.workspaceId;
      const db = await ops.database.create({ workspaceId, title: "Weeks" });
      const template = await ops.doc.create({
        workspaceId,
        parentId: db.database.id,
        title: "Week template",
      });
      const block = await ops.doc.createSyncedBlock({
        id: template.id,
        markdown: "## Routine\n\n- [ ] Review the week",
      });
      await ops.doc.updateBody({ id: template.id, markdown: `${block.embed}\n` });
      await ops.database.update({ id: db.database.id, templateIds: [template.id] });
      const row = await ops.database.createRow({
        databaseId: db.database.id,
        templateId: template.id,
        title: "Week 1",
      });
      return { row: row.id, template: template.id };
    });
    await page.goto(new URL(`d/${ids.row}`, url).href);
    await page.getByTestId("app-shell").waitFor();
    const block = synced().first();
    await block.getByText("Review the week", { exact: true }).waitFor();
    await block.getByRole("checkbox").first().click();
    await page.waitForTimeout(800);
    await shot("row");
    await page.goto(new URL(`d/${ids.template}`, url).href);
    await page.getByTestId("app-shell").waitFor();
    await until(
      async () => (await synced().first().getByRole("checkbox").first().isChecked()) === true,
      8000,
      "ticked in the template's copy",
    );
  });

  test("a page embedded inside itself is not drawn again", async () => {
    await note("Loop", "Loop text");
    await page.keyboard.press("Enter");
    await page.keyboard.type("![[Loop]]", { delay: 5 });
    await activeEditor(page).getByTestId("embed-cycle").waitFor();
  });
});
