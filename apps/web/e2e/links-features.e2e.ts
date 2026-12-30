// Links and the "expected features" plugins in a real browser: link preview and menu, click modifiers,
// link editing, embeds, slash menu, quick switcher, outline, backlinks, page icons and quick
// capture. Run: `bun run test:e2e:links` (builds first).
// E2E_URL=http://127.0.0.1:<port>/ runs against a dev server instead of the build.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { BrowserContext, Page } from "playwright";

import {
  activeEditor,
  activeTitle,
  MOD,
  newProfile,
  openApp,
  startServer,
  tabs,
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
  await page.screenshot({ path: `/tmp/lydie-links-${name}.png` });
}

// Creates a document from the sidebar's "+" with a title and a body typed line by line.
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
  // Links are indexed from the saved body.
  if (lines.length > 0) await untilSaved(page, title, lines.at(-1)!);
}

function link(name: string | RegExp) {
  return activeEditor(page).locator("a[data-type=wiki-link]").filter({ hasText: name }).first();
}

const menu = () => page.getByTestId("link-menu");
const preview = () => page.getByTestId("link-preview");

async function away() {
  await page.keyboard.press("Escape");
  await until(async () => (await menu().count()) === 0, 3000, "menu closed");
}

async function pointerAway() {
  await page.mouse.move(5, 450);
  await until(async () => (await preview().count()) === 0, 3000, "preview closed");
}

async function focusedTitle() {
  return await activeTitle(page).inputValue();
}

async function paneCount() {
  return await page.locator("[data-testid=tab-view][data-active]").count();
}

describe("link preview and menu", () => {
  test("hovering a link previews the note or its heading section; clicking shows the menu", async () => {
    await page.clock.install();
    await note(
      "Target",
      "Intro line.",
      "## Part two",
      "Inside part two.",
      "## Part three",
      "Later.",
    );
    await note("Source", "See [[Target]] and [[Target#Part two]] here");
    expect(await preview().count()).toBe(0);
    // Resting on a link previews it; leaving closes the preview.
    await link("Target > Part two").hover();
    await preview().waitFor();
    const text = await preview().innerText();
    expect(text).toContain("Inside part two.");
    expect(text).not.toContain("Later.");
    expect(await menu().count()).toBe(0);
    await shot("hover-heading");
    await pointerAway();
    // Clicking shows the actions, not the preview, and they stay when the pointer moves away.
    await link("Target > Part two").click();
    await menu().waitFor();
    expect(await preview().count()).toBe(0);
    expect(await menu().innerText()).not.toContain("Inside part two.");
    await shot("click-menu");
    await page.mouse.move(5, 450);
    await page.waitForTimeout(400);
    expect(await menu().count()).toBe(1);
    await away();
    // Moving out of the link closes it, and the editor keeps the keys. End from the selected link
    // goes to the end of the line instead of leaving the link selected (typing would replace it).
    await link(/^Target$/).click();
    await menu().waitFor();
    await page.keyboard.press("End");
    await until(async () => (await menu().count()) === 0, 2000, "leaving closes the menu");
    await page.keyboard.type(" more");
    await activeEditor(page).getByText("See Target and Target > Part two here more").waitFor();
    // Shift+Home from a selected link keeps it in the selection. Past ProseMirror's 500 ms
    // double-click window first (see the editing test).
    await page.clock.fastForward(600);
    await link("Target > Part two").click();
    await page.keyboard.press("Shift+Home");
    expect(await page.evaluate(() => String(window.getSelection()))).toBe(
      "See Target and Target > Part two",
    );
  });

  test("click modifiers: Mod and Mod+Shift new tab, Mod+Alt split", async () => {
    await note("Alpha", "Alpha body");
    await note("Beta", "Go to [[Alpha]] now");
    await link("Alpha").click({ modifiers: [MOD] });
    await until(async () => (await tabs(page).count()) === 2, 3000, "new tab");
    await until(async () => (await focusedTitle()) === "Alpha", 3000, "new tab focused");

    await tabs(page).filter({ hasText: "Beta" }).click();
    await link("Alpha").click({ modifiers: [MOD, "Shift"] });
    await until(async () => (await tabs(page).count()) === 3, 3000, "another tab");
    await until(async () => (await focusedTitle()) === "Alpha", 3000, "another tab focused");

    await tabs(page).filter({ hasText: "Beta" }).click();
    await link("Alpha").click({ modifiers: [MOD, "Alt"] });
    await until(async () => (await paneCount()) === 2, 3000, "split");
    // A second Mod+Alt-click reuses the pane beside.
    await page.locator("[data-testid=tab-view][data-active]").first().click();
    await tabs(page).filter({ hasText: "Beta" }).first().click();
    await link("Alpha").click({ modifiers: [MOD, "Alt"] });
    await until(async () => (await focusedTitle()) === "Alpha", 3000, "opened beside");
    expect(await paneCount()).toBe(2);
    await shot("split");
  });

  test("the web app's link to a page of this workspace opens it here, not in the browser", async () => {
    await note("Rho", "Rho body");
    let hex: string | undefined;
    await until(
      async () => (hex = /-([0-9a-f]{32})$/.exec(new URL(page.url()).pathname)?.[1]) !== undefined,
      3000,
      "titled URL",
    );
    const here = `https://app.lydie.co/w/acme/d/rho-${hex}`;
    const gone = "https://app.lydie.co/w/acme/d/gone-01a26062a1017606b93681084d0632e8";
    await note("Sigma", "to here", "to gone");
    const linkWord = async (back: number, href: string) => {
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
      for (let i = 0; i < back; i++) await page.keyboard.press("Shift+ArrowLeft");
      await page.evaluate((h) => navigator.clipboard.writeText(h), href);
      await page.keyboard.press(`${MOD}+v`);
      await activeEditor(page).locator(`a[href='${href}']`).waitFor();
    };
    await linkWord(4, gone);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    await linkWord(4, here);
    const urlLink = (href: string) => activeEditor(page).locator(`a[href='${href}']`);

    await urlLink(here).click();
    await menu()
      .getByRole("link", { name: /^Open$/ })
      .waitFor();
    expect(
      await menu()
        .getByRole("button", { name: /in browser$/ })
        .count(),
    ).toBe(0);
    await away();
    await urlLink(gone).click();
    await menu().getByRole("button", { name: "Open app.lydie.co in browser" }).waitFor();
    await away();

    await urlLink(here).click({ modifiers: [MOD] });
    await until(async () => (await focusedTitle()) === "Rho", 3000, "opened here");
    expect(await tabs(page).count()).toBe(2);
  });

  test("keyboard: Mod+K beside or over a hovered link opens the palette; on a selected link, the menu", async () => {
    await note("Kappa", "Kappa body");
    await note("Lambda", "x [[Kappa]]", "see web");
    // "web" becomes a Markdown link (see the pasting test for the frame wait).
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowLeft");
    await until(
      async () => (await page.evaluate(() => String(window.getSelection()))) === "web",
      3000,
      "selection",
    );
    await page.evaluate(() => navigator.clipboard.writeText("https://example.com/web"));
    await page.keyboard.press(`${MOD}+v`);
    const web = activeEditor(page).locator("a[href='https://example.com/web']");
    await web.waitFor();
    await away();
    const palette = page.getByRole("combobox", { name: "Command palette" });
    // The caret right after the wiki link, the pointer on it.
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    await link("Kappa").hover();
    await page.keyboard.press(`${MOD}+k`);
    await palette.waitFor();
    expect(await menu().count()).toBe(0);
    // The key cancelled the hover preview, so it does not open over the palette.
    await page.waitForTimeout(700);
    expect(await preview().count()).toBe(0);
    await page.keyboard.press("Escape");
    await until(async () => (await palette.count()) === 0, 2000, "palette closed");

    // A caret inside a Markdown link shows its menu; Mod+K still opens the palette and closes it.
    await web.click();
    await menu().waitFor();
    await page.keyboard.press(`${MOD}+k`);
    await palette.waitFor();
    await until(async () => (await menu().count()) === 0, 2000, "menu closed");
    await page.keyboard.press("Escape");
    await until(async () => (await palette.count()) === 0, 2000, "palette closed");

    // A selected wiki link: Mod+K moves focus into its menu; Escape returns to the editor.
    await link("Kappa").click();
    await menu().waitFor();
    await page.keyboard.press(`${MOD}+k`);
    await until(
      async () => await menu().evaluate((el) => el.contains(document.activeElement)),
      2000,
      "menu focused",
    );
    expect(await palette.count()).toBe(0);
    await page.keyboard.press("Escape");
    await until(async () => (await menu().count()) === 0, 2000, "closed");
    expect(
      await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
    ).toBeTrue();
  });

  test("edit a link's target with heading autocomplete, copy, unlink, and open it here", async () => {
    await page.clock.install();
    await note("Omega", "## First", "a", "## Second", "b");
    await note("Psi", "go [[Omega]] end");
    await link("Omega").click();
    await menu().getByRole("button", { name: "Edit link" }).click();
    const target = page.getByRole("combobox", { name: "Link target" });
    await target.fill("Omega#Sec");
    await page.getByRole("option", { name: /Second/ }).waitFor();
    await target.press("Enter");
    await link("Omega > Second").waitFor();
    await shot("edited");

    // ProseMirror takes clicks on one spot within 500 ms (by Date.now) for a double or triple
    // click (a word or the paragraph), even with clicks on the card between them; a person is
    // never that quick, so move the page's clock past it.
    const clickAgain = async (locator: ReturnType<typeof link>) => {
      await page.clock.fastForward(600);
      await locator.click();
    };
    await clickAgain(link("Omega > Second"));
    await menu().getByRole("button", { name: "Copy link" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("[[Omega#Second]]");

    await clickAgain(link("Omega > Second"));
    await menu().getByRole("button", { name: "Remove link" }).click();
    await until(
      async () => (await activeEditor(page).locator("a").count()) === 0,
      3000,
      "unlinked",
    );
    await activeEditor(page).getByText("go Omega > Second end").waitFor();
    // One Mod+Z brings the link back.
    await page.keyboard.press(`${MOD}+z`);
    await link("Omega > Second").waitFor();

    await clickAgain(link("Omega > Second"));
    await menu().getByRole("link", { name: "Open" }).click();
    await until(async () => (await focusedTitle()) === "Omega", 3000, "opened");
    expect(await tabs(page).count()).toBe(1);
  });

  test("Mod+K over selected text creates a link; pasting a URL over a selection makes a link", async () => {
    await note("Zeta", "Zeta body");
    await note("Eta", "read about zeta");
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press(`${MOD}+k`);
    const target = page.getByRole("combobox", { name: "Link target" });
    await target.waitFor();
    await target.fill("Zet");
    await page.getByRole("option", { name: "Zeta" }).waitFor();
    await target.press("Enter");
    await link("zeta").waitFor();

    await page.keyboard.press("End");
    await page.keyboard.type(" docs");
    // ProseMirror reads typed text from DOM mutations and then writes its selection back: a
    // Shift+Arrow sent in the same few milliseconds (faster than anyone types) is overwritten.
    // Let a frame pass, and check the selection before pasting over it.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
    await until(
      async () => (await page.evaluate(() => String(window.getSelection()))) === "docs",
      3000,
      "selection",
    );
    await page.evaluate(() => navigator.clipboard.writeText("https://example.com/docs"));
    await page.keyboard.press(`${MOD}+v`);
    await activeEditor(page).locator("a[href='https://example.com/docs']").waitFor();
    await activeEditor(page).locator("a[href='https://example.com/docs']").hover();
    await preview().getByTestId("url-preview").waitFor();
    expect(await preview().innerText()).toContain("example.com");
  });

  test("wiki links show the target's page icon; an unresolved one creates its note beside the source and resolves live", async () => {
    await note("Iconic", "has an icon");
    await page.evaluate(async () => {
      const { host } = (window as any).__lydie;
      const hits = await host.backend.query("doc.search", {
        workspaceId: host.app.workspace.workspaceId,
        text: "Iconic",
        limit: 5,
      });
      const doc = hits.find((h: { title: string }) => h.title === "Iconic");
      await host.backend.ops.doc.setProperties({ id: doc.id, set: { icon: "🚀" } });
    });
    await note("Home", "see [[Iconic]] and [[Not yet written]]");
    await activeEditor(page).locator('[data-page-icon="🚀"]').waitFor();
    await link("Not yet written").and(page.locator("[data-unresolved=true]")).waitFor();
    await link("Not yet written").hover();
    await preview().getByTestId("unresolved-preview").waitFor();
    await link("Not yet written").click();
    await menu().getByRole("button", { name: "Create note" }).click();
    await until(async () => (await focusedTitle()) === "Not yet written", 3000, "created");
    await treeItem(page, "Not yet written").waitFor();
    await page.goBack();
    await until(async () => (await focusedTitle()) === "Home", 3000, "back");
    await until(
      async () => (await activeEditor(page).locator("a[data-unresolved=true]").count()) === 0,
      5000,
      "resolved",
    );
  });

  test("embeds render the note or section read-only with an open affordance", async () => {
    await note("Embedded", "## Keep", "kept text", "## Skip", "skipped text");
    await note("Host", "![[Embedded#Keep]]");
    const embed = activeEditor(page).getByTestId("embed");
    await embed.waitFor();
    await embed.getByText("kept text").waitFor();
    expect(await embed.innerText()).not.toContain("skipped text");
    await shot("embed");
    await embed.getByRole("link", { name: "Open Embedded" }).click();
    await until(async () => (await focusedTitle()) === "Embedded", 3000, "opened");
  });

  test("dragging an uploaded image by the picture moves it, without a copy", async () => {
    // Listen first: Playwright turns on file chooser interception with a round trip it does not
    // wait for, so a listener added just before Enter can miss the dialog on a slow machine.
    const chooser = page.waitForEvent("filechooser");
    chooser.catch(() => {}); // awaited below; this only keeps an early failure from going unhandled
    await note("Pictures", "before");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/image", { delay: 20 });
    await page
      .getByRole("listbox", { name: "Insert block" })
      .getByRole("option", { name: /Image or file/, selected: true })
      .waitFor();
    await page.keyboard.press("Enter");
    await (
      await chooser
    ).setFiles({
      name: "pic.png",
      mimeType: "image/png",
      buffer: Buffer.from(PNG, "base64"),
    });
    const editor = activeEditor(page);
    const picture = editor.locator("img[alt='pic.png']");
    await picture.waitFor();
    await until(
      async () =>
        await picture.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
      5000,
      "image loaded",
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.type("after one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("after two");

    // Top-level blocks: the embed by its target, the rest by their text.
    const blocks = () =>
      editor.evaluate((root) =>
        [...(root.querySelector(".ProseMirror") ?? root).children].map((block) =>
          block.querySelector("[data-type=embed]") || block.matches("[data-type=embed]")
            ? "pic"
            : (block.textContent ?? ""),
        ),
      );
    expect(await blocks()).toEqual(["before", "pic", "after one", "after two"]);

    // A native drag from the picture itself (not the block handle) to just below "after one".
    const from = (await picture.boundingBox())!;
    const to = (await editor.getByText("after one").boundingBox())!;
    const x = from.x + from.width / 2;
    const startY = from.y + from.height / 2;
    const endY = to.y + to.height - 2;
    await page.mouse.move(x, startY);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(x, startY + ((endY - startY) * i) / 10);
    await page.mouse.up();
    await until(async () => (await blocks()).indexOf("pic") === 2, 3000, "moved");
    expect(await blocks()).toEqual(["before", "after one", "pic", "after two"]);
    expect(await editor.locator("img").count()).toBe(1);
  });

  test("dragging the grip on an image's edge sets its width, and its toolbar aligns it, in the file too", async () => {
    const drawn = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 200;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#4f7cff";
      context.fillRect(0, 0, 400, 200);
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    await upload("Sized", [
      { name: "wide.png", mimeType: "image/png", buffer: Buffer.from(drawn, "base64") },
    ]);
    const editor = activeEditor(page);
    const picture = editor.locator("img[alt='wide.png']");
    await picture.waitFor();
    const width = async () => Math.round((await picture.boundingBox())!.width);
    await until(async () => (await width()) === 400, 5000, "image loaded");
    const markdown = () =>
      page.evaluate(async () => {
        const { host } = (window as any).__lydie;
        const hits = await host.backend.query("doc.search", {
          workspaceId: host.app.workspace.workspaceId,
          text: "Sized",
          limit: 5,
        });
        const id = hits.find((h: { title: string }) => h.title === "Sized").id;
        const [doc] = await host.backend.query("doc.get", { id, includeBody: true });
        return (doc?.body?.markdown ?? "") as string;
      });
    const grip = editor.getByRole("separator", { name: "Resize image from the right" });
    const drag = async (dx: number) => {
      await picture.hover();
      const box = (await grip.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 5; i++) await page.mouse.move(x + (dx * i) / 5, y);
      await page.mouse.up();
    };

    // Past the pause that ends an undo step, so undoing the width leaves the upload.
    await page.waitForTimeout(1200);
    // The image is on the left, so only the edge under the pointer moves.
    await drag(-150);
    expect(await width()).toBe(250);
    const column = (await editor.locator("[data-type=embed]").boundingBox())!;
    expect(Math.abs((await picture.boundingBox())!.x - column.x)).toBeLessThan(1);
    await until(async () => (await markdown()).includes("![[wide.png|250]]"), 5000, "saved");
    // The block stayed where it was: the drag resized it, it did not move or copy it.
    expect(await editor.locator("img").count()).toBe(1);

    await page.keyboard.press(`${MOD}+z`);
    await until(async () => (await width()) === 400, 3000, "undone");

    await drag(-100);
    expect(await width()).toBe(300);
    await picture.hover();
    await page.getByTestId("image-toolbar").getByRole("button", { name: "Align right" }).click();
    await until(
      async () => {
        const box = (await picture.boundingBox())!;
        return Math.abs(box.x + box.width - (column.x + column.width)) < 1;
      },
      3000,
      "on the right",
    );
    await until(
      async () => (await markdown()).includes("![[wide.png|right|300]]"),
      5000,
      "aligned",
    );

    await picture.hover();
    await grip.dblclick();
    await until(async () => (await width()) === 400, 3000, "its own size again");
    await until(async () => (await markdown()).includes("![[wide.png|right]]"), 5000, "kept right");
  });

  test("a tall image is as wide as its file makes it, however tall that is", async () => {
    const drawn = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 300;
      canvas.height = 1500;
      canvas.getContext("2d")!.fillRect(0, 0, 300, 1500);
      return canvas.toDataURL("image/png").split(",")[1]!;
    });
    await upload("Tall", [
      { name: "tall.png", mimeType: "image/png", buffer: Buffer.from(drawn, "base64") },
    ]);
    const picture = activeEditor(page).locator("img[alt='tall.png']");
    await picture.waitFor();
    await until(
      async () => Math.round((await picture.boundingBox())?.height ?? 0) === 1500,
      5000,
      "its own height",
    );
    expect(Math.round((await picture.boundingBox())!.width)).toBe(300);
  });

  test("a Markdown image keeps its width at the end of its alt text", async () => {
    await page.evaluate(async () => {
      const { host } = (window as any).__lydie;
      const canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 200;
      canvas.getContext("2d")!.fillRect(0, 0, 400, 200);
      const doc = await host.backend.ops.doc.create({
        workspaceId: host.app.workspace.workspaceId,
        title: "Plain image",
      });
      await host.backend.ops.doc.updateBody({
        id: doc.id,
        markdown: `![A cat|200](${canvas.toDataURL("image/png")})\n`,
      });
      host.app.openDoc(doc.id);
    });
    const editor = activeEditor(page);
    const picture = editor.locator("img[alt='A cat']");
    await picture.waitFor();
    const width = async () => Math.round((await picture.boundingBox())!.width);
    await until(async () => (await width()) === 200, 5000, "the file's width");
    await picture.hover();
    const box = (await editor
      .getByRole("separator", { name: "Resize image from the left" })
      .boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 5; i++) await page.mouse.move(x - 10 * i, y);
    await page.mouse.up();
    expect(await width()).toBe(250);
    await until(
      async () =>
        await page.evaluate(async () => {
          const { host } = (window as any).__lydie;
          const hits = await host.backend.query("doc.search", {
            workspaceId: host.app.workspace.workspaceId,
            text: "Plain image",
            limit: 5,
          });
          const [doc] = await host.backend.query("doc.get", { id: hits[0].id, includeBody: true });
          return ((doc?.body?.markdown ?? "") as string).startsWith("![A cat|250](data:image/png");
        }),
      5000,
      "saved",
    );
  });

  // Uploads files through the slash menu's "Image or file" into a new note.
  async function upload(
    title: string,
    files: { name: string; mimeType: string; buffer: Buffer }[],
  ) {
    const chooser = page.waitForEvent("filechooser");
    chooser.catch(() => {});
    await note(title, "before");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/image", { delay: 20 });
    await page
      .getByRole("listbox", { name: "Insert block" })
      .getByRole("option", { name: /Image or file/, selected: true })
      .waitFor();
    await page.keyboard.press("Enter");
    await (await chooser).setFiles(files);
  }

  test("an uploaded PDF shows its pages, not a page that does not exist", async () => {
    await upload("Papers", [
      { name: "spec.pdf", mimeType: "application/pdf", buffer: pdfWithPages(2) },
    ]);
    const editor = activeEditor(page);
    const embed = editor.locator("[data-testid=file-embed][data-kind=pdf]");
    await embed.waitFor();
    expect(await embed.innerText()).toMatch(/spec\.pdf\s*PDF · \d+ B/);
    expect(await embed.getByRole("link", { name: "Download" }).getAttribute("download")).toBe(
      "spec.pdf",
    );
    expect(await editor.innerText()).not.toContain("does not exist yet");

    const viewer = embed.getByTestId("pdf-viewer");
    await until(async () => (await viewer.getAttribute("data-pages")) === "2", 15_000, "opened");
    const first = viewer.locator("[data-testid=pdf-page][data-page='1'][data-drawn]");
    await first.waitFor({ timeout: 15_000 });
    // pdf.js drew the page's text: dark pixels on the white page.
    const inked = await first.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 100 && data[i + 3]! > 0) dark++;
      return dark;
    });
    expect(inked).toBeGreaterThan(50);
    await shot("pdf");
  });

  test("a long PDF draws only the pages near where the reader is", async () => {
    await upload("Long read", [
      { name: "long.pdf", mimeType: "application/pdf", buffer: pdfWithPages(12) },
    ]);
    const viewer = activeEditor(page).getByTestId("pdf-viewer");
    await until(async () => (await viewer.getAttribute("data-pages")) === "12", 15_000, "opened");
    const pageOne = viewer.locator("[data-testid=pdf-page][data-page='1']");
    await pageOne.and(page.locator("[data-drawn]")).waitFor({ timeout: 15_000 });
    // To the end: the last page is drawn, the first gives its pixels back but keeps its room.
    await viewer
      .locator("> div")
      .first()
      .evaluate((box) => (box.scrollTop = box.scrollHeight));
    await viewer
      .locator("[data-testid=pdf-page][data-page='12'][data-drawn]")
      .waitFor({ timeout: 15_000 });
    await until(
      async () => (await pageOne.getAttribute("data-drawn")) === null,
      5000,
      "page 1 released",
    );
    expect(await pageOne.locator("canvas").evaluate((c: HTMLCanvasElement) => c.width)).toBe(0);
    expect((await pageOne.boundingBox())!.height).toBeGreaterThan(100);
    // Back to the top: drawn again.
    await viewer
      .locator("> div")
      .first()
      .evaluate((box) => (box.scrollTop = 0));
    await pageOne.and(page.locator("[data-drawn]")).waitFor({ timeout: 15_000 });
  });

  test("a PDF opened at a page stays where the reader scrolled when the window resizes", async () => {
    await upload("At a page", [
      { name: "paged.pdf", mimeType: "application/pdf", buffer: pdfWithPages(6) },
    ]);
    // Point the embed at page 4.
    await note("Page link", "![[paged.pdf#page=4]]");
    const viewer = activeEditor(page).getByTestId("pdf-viewer");
    const box = viewer.locator("> div").first();
    const tops = () =>
      viewer
        .locator("[data-testid=pdf-page]")
        .evaluateAll((pages) => pages.map((p) => (p as HTMLElement).offsetTop));
    await until(
      async () => {
        const at = await box.evaluate((b) => b.scrollTop);
        return at > 0 && at === (await tops())[3];
      },
      15_000,
      "opened at page 4",
    );
    await box.evaluate((b) => (b.scrollTop = 0));
    // Narrower than the page column, so the viewer itself changes width and redraws.
    const widthBefore = await box.evaluate((b) => b.clientWidth);
    await page.setViewportSize({ width: 640, height: 800 });
    // The pages laid out at the new width (the viewer's width less its padding), then two frames
    // for React's effects of that render, which is where a jump back to page 4 would happen.
    await until(
      () =>
        box.evaluate((b, before) => {
          const first = b.querySelector<HTMLElement>("[data-testid=pdf-page]")!;
          return b.clientWidth < before && first.offsetWidth === b.clientWidth - 24;
        }, widthBefore),
      3000,
      "pages at the narrower width",
    );
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
    );
    expect(await box.evaluate((b) => b.scrollTop)).toBe(0);
  });

  test("dragging the grip under a PDF sets its height, in the file too, after a reload", async () => {
    await upload("Big read", [
      { name: "big.pdf", mimeType: "application/pdf", buffer: pdfWithPages(6) },
    ]);
    await note("Big link", "![[big.pdf#page=2]]");
    const viewer = () => activeEditor(page).getByTestId("pdf-viewer");
    const box = () => viewer().locator("[data-pdf-scroller]");
    const grip = () => activeEditor(page).getByRole("separator", { name: "Resize PDF" });
    const height = async () => Math.round((await box().boundingBox())!.height);
    const markdown = () =>
      page.evaluate(async () => {
        const { host } = (window as any).__lydie;
        const hits = await host.backend.query("doc.search", {
          workspaceId: host.app.workspace.workspaceId,
          text: "Big link",
          limit: 5,
        });
        const id = hits.find((h: { title: string }) => h.title === "Big link").id;
        const [doc] = await host.backend.query("doc.get", { id, includeBody: true });
        return ((doc?.body?.markdown ?? "") as string).trim();
      });
    const opened = () =>
      until(async () => (await viewer().getAttribute("data-pages")) === "6", 15_000, "opened");
    const drag = async (dy: number, escape = false) => {
      await grip().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await viewer().hover();
      const b = (await grip().boundingBox())!;
      const x = b.x + b.width / 2;
      const y = b.y + b.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      for (let i = 1; i <= 5; i++) await page.mouse.move(x, y + (dy * i) / 5);
      if (escape) await page.keyboard.press("Escape");
      await page.mouse.up();
    };

    await opened();
    expect(await height()).toBe(640);
    await drag(-240);
    expect(await height()).toBe(400);
    await until(
      async () => (await markdown()) === "![[big.pdf#page=2&height=400]]",
      5000,
      "saved with the page",
    );
    // Escape puts the height back and writes nothing.
    await drag(200, true);
    expect(await height()).toBe(400);

    await page.reload();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    await treeItem(page, "Big link").first().click();
    await opened();
    await until(async () => (await height()) === 400, 5000, "the saved height");
    expect(await markdown()).toBe("![[big.pdf#page=2&height=400]]");

    await drag(300);
    expect(await height()).toBe(700);
    await until(
      async () => (await markdown()) === "![[big.pdf#page=2&height=700]]",
      5000,
      "saved taller",
    );
    // Still a scrolling box of pages, drawn at the new height down to the last one.
    expect(await box().evaluate((b) => b.scrollHeight > b.clientHeight)).toBe(true);
    await box().evaluate((b) => (b.scrollTop = b.scrollHeight));
    await viewer()
      .locator("[data-testid=pdf-page][data-page='6'][data-drawn]")
      .waitFor({ timeout: 15_000 });
    await shot("pdf-resized");

    await viewer().hover();
    await grip().dblclick();
    await until(async () => (await height()) === 640, 3000, "its own height again");
    await until(async () => (await markdown()) === "![[big.pdf#page=2]]", 5000, "saved without");
  });

  test("other files show a card or a player, and a missing file says so", async () => {
    await upload("Files", [
      { name: "notes.zip", mimeType: "application/zip", buffer: Buffer.alloc(2048, 1) },
      { name: "tone.wav", mimeType: "audio/wav", buffer: silentWav() },
    ]);
    const editor = activeEditor(page);
    const card = editor.locator("[data-testid=file-embed][data-kind=file]");
    await card.waitFor();
    expect(await card.innerText()).toMatch(/notes\.zip\s*ZIP · 2 KB/);
    expect(await card.getByRole("link", { name: "Download" }).getAttribute("download")).toBe(
      "notes.zip",
    );
    const audio = editor.locator("[data-testid=file-embed][data-kind=audio] audio[controls]");
    await audio.waitFor();
    expect(await audio.getAttribute("src")).toMatch(/^blob:/);
    await shot("file-card");

    await note("Missing file", "![[gone.pdf]]");
    const missing = activeEditor(page).locator("[data-testid=file-embed][data-kind=missing]");
    await missing.waitFor();
    expect(await missing.innerText()).toBe("File not found: gone.pdf");
    expect(await missing.getAttribute("data-embed-card")).toBe("");
    expect(await activeEditor(page).getByRole("button", { name: "Create note" }).count()).toBe(0);

    // A page whose title looks like a file name is still a page.
    await note("Notes 1.2", "versioned text");
    await note("Versions", "![[Notes 1.2]]");
    await activeEditor(page).getByTestId("embed").getByText("versioned text").waitFor();
  });
});

// A PDF of `pages` US-letter pages, each with a line of large text, with a correct xref table.
function pdfWithPages(pages: number): Buffer {
  const objects: string[] = [];
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (let i = 0; i < pages; i++) {
    const stream = `BT /F1 48 Tf 72 640 Td (Page ${i + 1} of the spec) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

// A tenth of a second of 8 kHz mono silence.
function silentWav(): Buffer {
  const samples = 800;
  const wav = Buffer.alloc(44 + samples);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples, 40);
  wav.fill(128, 44);
  return wav;
}

// A 240×120 teal PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4CAIAAABD1OhwAAAA+UlEQVR42u3SAQkAAAzDsEm51Em/jXMCUVCaaeGNSIChwdBgaDA0hgZDg6HB0GBoDA2GBkODocHQGBoMDYYGQ4OhMTQYGgwNhgZDY2gwNBgaDA2GxtBgaDA0GBoMjaHB0GBoMDSGBkODocHQYGgMDYYGQ4OhwdAYGgwNhgZDg6ExNBgaDA2GBkNjaDA0GBoMDYbG0GBoMDQYGgyNocHQYGgwNBgaQ4OhwdBgaAwNhgZDg6HB0BgaDA2GBkODoTE0GBoMDYYGQ2NoMDQYGgwNhsbQYGgwNBgaDI2hwdBgaDA0GBpDg6HB0GBoDK0ChgZDg6HB0BgaDA23LE9Gl2OWx85OAAAAAElFTkSuQmCC";

describe("slash menu", () => {
  test("/ inserts a heading and a task list", async () => {
    await note("Slashy", "start");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/hd2", { delay: 20 });
    const menu = page.getByRole("listbox", { name: "Insert block" });
    await menu.getByRole("option", { name: /Heading 2/, selected: true }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("A heading");
    await activeEditor(page).locator("h2", { hasText: "A heading" }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("/todo", { delay: 20 });
    await menu.getByRole("option", { name: /Task List/ }).waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Buy milk");
    await activeEditor(page)
      .locator("ul[data-type=taskList]")
      .getByText("Buy milk", { exact: true })
      .waitFor();
    await shot("slash");
    // Commands on the open document are reachable by typing; app-wide ones stay in the palette.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/document", { delay: 20 });
    await menu.getByRole("option", { name: /Delete document/ }).waitFor();
    expect(
      await menu.getByRole("option", { name: /New document|Collapse all documents/ }).count(),
    ).toBe(0);
    await page.keyboard.press("Escape");
  });

  test("link to page and embed page through the picker", async () => {
    await note("Pickable", "picked body");
    await note("Picker host", "x");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/linkpage", { delay: 20 });
    const menu = page.getByRole("listbox", { name: "Insert block" });
    await menu.getByRole("option").first().filter({ hasText: "Link to page" }).waitFor();
    await page.keyboard.press("Enter");
    const box = page.getByRole("combobox", { name: "Link to page" });
    await box.fill("Pickab");
    await page.getByRole("option", { name: "Pickable" }).waitFor();
    await box.press("Enter");
    await link("Pickable").waitFor();
    // The picker hands focus back to the editor once it has closed.
    await until(
      async () => await activeEditor(page).evaluate((el) => el.contains(document.activeElement)),
      3000,
      "editor focus",
    );
    await page.keyboard.press("Enter");
    await page.keyboard.type("/embed", { delay: 20 });
    await menu.getByRole("option").first().filter({ hasText: "Embed page" }).waitFor();
    await page.keyboard.press("Enter");
    const embedBox = page.getByRole("combobox", { name: "Embed page" });
    await embedBox.fill("Pickab");
    await page.getByRole("option", { name: "Pickable" }).waitFor();
    await embedBox.press("Enter");
    await activeEditor(page).getByTestId("embed").getByText("picked body").waitFor();
  });
});

describe("quick switcher", () => {
  async function open() {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+o`);
    const box = page.getByRole("combobox", { name: "Quick switcher" });
    await box.waitFor();
    return box;
  }

  test("opens a fuzzy match here, in a new tab and to the side, and creates on Enter", async () => {
    await note("Roadmap notes", "a");
    await note("Quarterly roadmap", "b");
    let box = await open();
    await box.pressSequentially("rdmpnts", { delay: 10 });
    await page.getByRole("option", { name: /Roadmap notes/ }).waitFor();
    await box.press("Enter");
    await until(async () => (await focusedTitle()) === "Roadmap notes", 3000, "opened here");
    expect(await tabs(page).count()).toBe(1);

    box = await open();
    await box.fill("Quarterly roadmap");
    await page.getByRole("option", { name: /Quarterly roadmap/ }).waitFor();
    await box.press(`${MOD}+Enter`);
    await until(async () => (await tabs(page).count()) === 2, 3000, "new tab");

    box = await open();
    await box.fill("Roadmap notes");
    await page
      .getByRole("option", { name: /Roadmap notes/ })
      .first()
      .waitFor();
    await box.press(`${MOD}+Alt+Enter`);
    await until(async () => (await paneCount()) === 2, 3000, "split");

    box = await open();
    await box.fill("Brand new page");
    await page.getByRole("option", { name: /Create “Brand new page”/ }).waitFor();
    await box.press("Enter");
    await until(async () => (await focusedTitle()) === "Brand new page", 3000, "created");
  });

  test("# lists the active note's headings, > runs commands", async () => {
    await note("Long read", "## Alpha part", "x", "## Beta part", "y");
    let box = await open();
    await box.fill("#beta");
    await page.getByRole("option", { name: /Beta part/ }).waitFor();
    await box.press("Enter");
    box = await open();
    await box.fill(">show outline");
    await page.getByRole("option", { name: /Show outline/ }).waitFor();
    await box.press("Enter");
    await page.getByTestId("outline").waitFor();
  });
});

describe("outline and backlinks", () => {
  test("outline follows the editor live and scrolls on click", async () => {
    const filler = Array.from({ length: 30 }, (_, i) => `Line ${i}`);
    await note(
      "Outlined",
      "## First heading",
      ...filler,
      "## Second heading",
      ...filler,
      "## Third heading",
      ...filler,
    );
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+o`);
    const box = page.getByRole("combobox", { name: "Quick switcher" });
    await box.fill(">show outline");
    await box.press("Enter");
    const outline = page.getByTestId("outline");
    await outline.getByRole("button", { name: "Third heading" }).waitFor();
    await outline.getByRole("button", { name: "Third heading" }).click();
    await until(
      async () =>
        (await outline
          .getByRole("button", { name: "Third heading" })
          .getAttribute("aria-current")) === "location",
      3000,
      "current section",
    );
    // Live: a new heading shows without a save.
    await activeEditor(page).press(`${MOD}+End`);
    await page.keyboard.press("Enter");
    await page.keyboard.type("## Fourth heading");
    await outline.getByRole("button", { name: "Fourth heading" }).waitFor({ timeout: 2000 });
    await shot("outline");
  });

  test("a link picked after [[ is a backlink with context; an unlinked mention links in one click and Mod+Z undoes it", async () => {
    await note("Garden", "About plants.");
    await note("Diary", "Spent the day in the ");
    await page.keyboard.type("[[Gard", { delay: 20 });
    await page.getByRole("listbox", { name: "Link to document" }).getByText("Garden").waitFor();
    await page.keyboard.press("Enter");
    await link("Garden").waitFor();
    await page.keyboard.type(" weeding.");
    await untilSaved(page, "Diary", "Garden weeding");
    await note("Plans", "Next week: water the garden again.");
    await treeItem(page, "Garden").click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+Alt+]`);
    const panel = page.getByTestId("links-panel");
    await panel.getByTestId("backlink").getByText("weeding", { exact: false }).waitFor();
    const mention = panel.getByTestId("unlinked-mention").filter({ hasText: "Plans" });
    await mention.waitFor();
    await mention.getByRole("button", { name: "Link mention in Plans" }).click();
    await panel.getByTestId("backlink").filter({ hasText: "Plans" }).waitFor();
    await until(
      async () => (await panel.getByTestId("unlinked-mention").count()) === 0,
      5000,
      "linked",
    );
    await shot("backlinks");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+z`);
    await panel.getByTestId("unlinked-mention").filter({ hasText: "Plans" }).waitFor();
  });

  test("a page many pages link to lists fifty of them, says there are more, and shows them", async () => {
    await note("Hub", "Everything leads here.");
    await page.evaluate(async () => {
      // oxlint-disable-next-line typescript/no-explicit-any -- the page's own handle for these suites
      const { host } = (window as any).__lydie;
      const { workspaceId } = host.backend.info;
      for (let i = 1; i <= 60; i++)
        await host.backend.ops.doc.create({
          workspaceId,
          title: `Source ${String(i).padStart(2, "0")}`,
          markdown: "See [[Hub]].\n",
        });
    });
    await treeItem(page, "Hub").click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+Alt+]`);
    const panel = page.getByTestId("links-panel");
    await panel.getByRole("heading", { name: "Linked mentions · 50+" }).waitFor();
    const rows = panel.getByTestId("backlink");
    expect(await rows.count()).toBe(50);
    // The list never empties while the longer one is read.
    await rows.first().evaluate((row) => {
      const list = row.parentElement!;
      const seen = window as unknown as { fewest: number };
      seen.fewest = list.childElementCount;
      new MutationObserver(() => {
        seen.fewest = Math.min(seen.fewest, list.isConnected ? list.childElementCount : 0);
      }).observe(document.body, { childList: true, subtree: true });
    });
    await panel.getByRole("button", { name: "Show more" }).click();
    await panel.getByRole("heading", { name: "Linked mentions · 60" }).waitFor();
    expect(await rows.count()).toBe(60);
    expect(await panel.getByRole("button", { name: "Show more" }).count()).toBe(0);
    expect(
      await page.evaluate(() => (window as unknown as { fewest: number }).fewest),
    ).toBeGreaterThanOrEqual(50);
  });
});

describe("page covers", () => {
  const view = () => page.locator("[data-testid=tab-view][data-focused]");
  const cover = () => view().getByTestId("page-cover");
  const picker = () => page.getByTestId("cover-picker");
  const png = Buffer.from(PNG, "base64");
  const button = (name: string) => view().getByRole("button", { name, exact: true });
  const opacity = (name: string) =>
    button(name).evaluate((el) => Number(getComputedStyle(el.parentElement!).opacity));
  const image = () => cover().locator("img");

  async function openPicker() {
    await activeTitle(page).hover();
    await button("Add cover").click();
    await picker().waitFor();
  }

  test("the buttons above the title stay while the pointer goes to them from anywhere on it", async () => {
    await note("Hover", "Text");
    const title = (await activeTitle(page).boundingBox())!;
    const row = (await button("Add icon").boundingBox())!;
    const barAfterFrame = () =>
      button("Add icon").evaluate(
        (el) =>
          new Promise<{ opacity: number; transitions: number }>((resolve) =>
            requestAnimationFrame(() => {
              const bar = el.parentElement!;
              resolve({
                opacity: Number(getComputedStyle(bar).opacity),
                transitions: bar.getAnimations().length,
              });
            }),
          ),
      );
    // Up from the title's far end, which is not under the buttons, and beside the column.
    for (const x of [title.x + 20, title.x + title.width - 20, title.x - 60]) {
      await page.mouse.move(title.x + 20, title.y + title.height + 250);
      await until(async () => (await opacity("Add icon")) === 0, 2000, "hidden away from them");
      await page.mouse.move(title.x + 20, title.y + 10);
      await until(async () => (await opacity("Add icon")) === 1, 2000, "shown over the title");
      for (let y = title.y - 1; y >= row.y; y -= 4) {
        await page.mouse.move(x, y);
        // Hiding is a delayed CSS transition, which shows in getAnimations() as soon as it is
        // scheduled: none after the move's frame means the buttons are not on their way out.
        expect(await barAfterFrame()).toEqual({ opacity: 1, transitions: 0 });
        expect((await button("Add icon").boundingBox())!.y).toBe(row.y);
      }
    }
  });

  test("a color or gradient is set at once, the picker stays open, and Mod+Z goes back", async () => {
    await note("Colors", "Text");
    await openPicker();
    await picker().getByRole("option", { name: "Teal", exact: true }).click();
    await page.locator("[data-cover-color=teal]").waitFor();
    await picker().getByRole("option", { name: "Dusk", exact: true }).click();
    await until(
      async () =>
        (await cover().evaluate((el) => getComputedStyle(el).backgroundImage)).includes("gradient"),
      3000,
      "gradient",
    );
    await picker().getByRole("option", { name: "Dusk", selected: true }).waitFor();
    await shot("cover-gallery");
    await page.keyboard.press("Escape");
    await picker().waitFor({ state: "detached" });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+z`);
    await page.locator("[data-cover-color=teal]").waitFor();
    await cover().hover();
    await button("Change cover").click();
    await picker().getByRole("button", { name: "Remove" }).click();
    await cover().waitFor({ state: "detached" });
    await button("Add cover").waitFor();
  });

  test("an uploaded image is the page's cover, also when its name is taken", async () => {
    await note("First", "Text");
    for (const name of ["First", "Second"]) {
      if (name === "Second") await note(name, "Text");
      await openPicker();
      await picker().getByRole("tab", { name: "Upload" }).click();
      const choosing = page.waitForEvent("filechooser");
      await picker().getByRole("button", { name: "Choose image…" }).click();
      const chooser = await choosing;
      await chooser.setFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: png });
      await picker().getByRole("alert").filter({ hasText: "PNG" }).waitFor();
      const again = page.waitForEvent("filechooser");
      await picker().getByRole("button", { name: "Choose image…" }).click();
      await (await again).setFiles({ name: "image.png", mimeType: "image/png", buffer: png });
      await picker().waitFor({ state: "detached" });
      await until(
        () => image().evaluate((el) => (el as HTMLImageElement).naturalWidth > 0),
        5000,
        "image shown",
      );
      const shown = await cover().getAttribute("data-cover");
      expect(shown).toBe(name === "First" ? "image.png" : "image 2.png");
    }
    await cover().hover();
    await button("Reposition").click();
    const box = (await cover().boundingBox())!;
    await page.mouse.move(box.x + 300, box.y + 150);
    await page.mouse.down();
    await page.mouse.move(box.x + 300, box.y + 100, { steps: 4 });
    await page.mouse.up();
    await button("Save position").click();
    await until(
      async () => (await image().evaluate((el) => el.style.objectPosition)) !== "50% 50%",
      3000,
      "repositioned",
    );
  });

  test("a link to an image is the cover; one that shows nothing is refused", async () => {
    await context.route("https://images.example.com/**", (route) =>
      route.request().url().endsWith("/peak.png")
        ? route.fulfill({ contentType: "image/png", body: png })
        : route.fulfill({ contentType: "text/html", body: "<p>A page</p>" }),
    );
    await note("Linked", "Text");
    // From the palette, which opens the picker on the page at that tab.
    await page.keyboard.press(`${MOD}+k`);
    await page.keyboard.type("Set page cover");
    await page.getByRole("option", { name: "Set page cover" }).click();
    await page.keyboard.type("link to");
    await page.getByRole("option", { name: "Link to an image…" }).click();
    const field = picker().getByRole("textbox", { name: "Link to an image" });
    await field.waitFor();
    await until(
      () => field.evaluate((el) => el === document.activeElement),
      2000,
      "focus in the field",
    );
    await page.keyboard.type("https://images.example.com/about");
    await page.keyboard.press("Enter");
    await picker().getByRole("alert").filter({ hasText: "No image" }).waitFor();
    await field.fill("https://images.example.com/peak.png");
    await page.keyboard.press("Enter");
    await picker().waitFor({ state: "detached" });
    expect(await image().getAttribute("src")).toBe("https://images.example.com/peak.png");
    // Opened with a press on its tab, the field has focus too.
    await cover().hover();
    await button("Change cover").click();
    await picker().getByRole("tab", { name: "Link" }).click();
    await until(
      () => field.evaluate((el) => el === document.activeElement),
      2000,
      "focus in the field after a press",
    );
  });
});

describe("page icons and quick capture", () => {
  test("an icon set on a page shows in its tab, the switcher and link previews; Mod+Z removes it", async () => {
    await note("Rocket", "Launch plans");
    await note("Mission", "See [[Rocket]]");
    await treeItem(page, "Rocket").click();
    const view = page.locator("[data-testid=tab-view][data-focused]");
    // Hidden until the title (or the buttons' own row) is hovered, and kept while the picker is open.
    await view.getByRole("textbox", { name: "Title" }).hover();
    const add = view.getByTestId("page-decor").getByRole("button", { name: "Add icon" });
    await add.click();
    const picker = page.getByTestId("icon-picker");
    await picker.getByRole("tab", { name: "Icons", selected: true }).waitFor();
    await page.mouse.move(0, 0);
    await until(
      async () => (await add.evaluate((el) => getComputedStyle(el.parentElement!).opacity)) === "1",
      2000,
      "buttons stay while the picker is open",
    );
    // One search covers icons, emoji and doodles, the open tab's first. Enter takes the first match;
    // the text typed is never the icon.
    await picker.getByRole("tab", { name: "Emoji" }).click();
    const search = picker.getByRole("searchbox", { name: "Search icons" });
    await search.fill("rocket");
    await picker.getByRole("option", { name: "rocket", exact: true }).waitFor();
    await search.press("Enter");
    await tabs(page).filter({ hasText: "Rocket" }).locator("[data-page-icon='🚀']").waitFor();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+o`);
    const box = page.getByRole("combobox", { name: "Quick switcher" });
    await box.fill("Rocket");
    await page
      .getByRole("option", { name: /Rocket/ })
      .locator("[data-page-icon='🚀']")
      .waitFor();
    await box.press("Escape");
    await treeItem(page, "Mission").click();
    await link("Rocket").hover();
    await preview().locator("[data-page-icon='🚀']").waitFor();
    await shot("icon");
    await pointerAway();
    await treeItem(page, "Rocket").click();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+z`);
    await until(
      async () =>
        (await tabs(page).filter({ hasText: "Rocket" }).locator("[data-page-icon]").count()) === 0,
      3000,
      "icon undone",
    );
    // An icon from the set in a colour, kept as text in the page's properties; its drawing
    // arrives in its own small chunk.
    await view.getByRole("textbox", { name: "Title" }).hover();
    await add.click();
    // The swatch's radio input is visually hidden: click the swatch (its label).
    const swatch = (name: string) =>
      picker.locator("label").filter({ has: page.getByRole("radio", { name: `Colour ${name}` }) });
    await swatch("green").click();
    // In Suggested and in its category.
    await picker.getByRole("option", { name: "Archive", exact: true }).first().click();
    await tabs(page)
      .filter({ hasText: "Rocket" })
      .locator("[data-page-icon='mingcute:archive:green'] svg[data-icon=archive] path")
      .waitFor();
    // A doodle, on its own tab.
    await view.getByRole("button", { name: "Change page icon" }).click();
    await picker.getByRole("tab", { name: "Doodles" }).click();
    await swatch("blue").click();
    await picker.getByRole("option", { name: "Spiral" }).click();
    await tabs(page)
      .filter({ hasText: "Rocket" })
      .locator("[data-page-icon='doodle:spiral:blue'] svg[data-doodle=spiral]")
      .waitFor();
    // From the open tab's icon. Backspace in the search is the picker's, not the tab's (which
    // closes on it).
    await picker.waitFor({ state: "hidden" });
    await tabs(page)
      .filter({ hasText: "Rocket" })
      .getByRole("button", { name: "Change icon" })
      .click();
    const tabSearch = picker.getByRole("searchbox", { name: "Search icons" });
    await tabSearch.pressSequentially("pizzaa");
    await tabSearch.press("Backspace");
    await picker.getByRole("option", { name: "Pizza", exact: true }).first().click();
    await tabs(page)
      .filter({ hasText: "Rocket" })
      .locator("[data-page-icon^='mingcute:pizza']")
      .waitFor();
    // From the row's menu in the tree, for a page that is not the open one: the same picker beside
    // the menu. A pick closes both.
    await treeItem(page, "Mission").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Icon" }).hover();
    await picker.getByRole("searchbox", { name: "Search icons" }).fill("rocket");
    await picker.getByRole("option", { name: "Rocket", exact: true }).first().click();
    await treeItem(page, "Mission").locator("[data-page-icon^='mingcute:rocket']").waitFor();
    await page.getByRole("menu").waitFor({ state: "detached" });
  });

  test("quick capture appends to the inbox", async () => {
    // Its shortcut, Mod+Shift+I, is the browser's in a browser tab: open it from the palette.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press(`${MOD}+k`);
    const palette = page.getByRole("combobox", { name: "Command palette" });
    await palette.fill("quick capture");
    await page.getByRole("option", { name: /Quick capture/ }).waitFor();
    await palette.press("Enter");
    const box = page.getByRole("textbox", { name: "Capture" });
    await box.fill("Idea: tiny app");
    await box.press(`${MOD}+Enter`);
    await treeItem(page, "Inbox").click();
    await activeEditor(page)
      .getByText(/\d\d:\d\d Idea: tiny app/)
      .waitFor();
    await shot("capture");
  });

  test("quick capture makes a page, then adds to the page that is picked", async () => {
    const dialog = page.getByRole("dialog", { name: "Quick capture" });
    const box = dialog.getByRole("textbox", { name: "Capture" });
    const open = () =>
      page.evaluate(() => (window as any).__lydie.host.app.runCommand("quick-capture.open"));

    await open();
    await dialog.getByRole("button", { name: "New page" }).click();
    await box.fill("Trip to Oslo");
    await box.press("Enter");
    await box.pressSequentially("Book the train");
    // Sends and keeps the box open for the next one.
    await box.press(`${MOD}+Alt+Enter`);
    await treeItem(page, "Trip to Oslo").waitFor();
    await until(async () => (await box.textContent()) === "", 5000, "the box emptied");

    await dialog.getByRole("button", { name: "Add to a page" }).click();
    await box.pressSequentially("Pack a **raincoat**");
    // No page chosen yet: sending asks for one, and keeps the text.
    await box.press(`${MOD}+Enter`);
    await dialog.getByLabel("Add to the page").fill("oslo");
    await dialog.getByRole("option", { name: "Trip to Oslo" }).waitFor();
    await page.keyboard.press("Enter");
    await box.press(`${MOD}+Enter`);
    await dialog.waitFor({ state: "detached" });

    await treeItem(page, "Trip to Oslo").click();
    await activeEditor(page).getByText("Book the train").waitFor();
    await activeEditor(page).locator("strong", { hasText: "raincoat" }).waitFor();
  });
});

describe("mentions", () => {
  test("@ links a page and today's date (as wiki links)", async () => {
    await note("Budget", "Numbers");
    await note("Meeting log", "Discussed ");
    await page.keyboard.type("@budg", { delay: 20 });
    const menu = page.getByRole("listbox", { name: "Mention" });
    await menu.getByRole("option", { name: /Budget/ }).waitFor();
    await page.keyboard.press("Enter");
    await link("Budget").waitFor();
    await page.keyboard.type("on @tod", { delay: 20 });
    await menu.getByRole("option", { name: /Today/ }).waitFor();
    await page.keyboard.press("Enter");
    const today = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    await link(today).waitFor();
    await shot("mentions");
  });
});

describe("pasting and dropping files", () => {
  // The page's top-level blocks: an embed by its target, the rest by their text (blank ones left out).
  const blocks = () =>
    activeEditor(page).evaluate((root) =>
      [...(root.querySelector(".ProseMirror") ?? root).children]
        .map((block) => {
          const embed = block.matches("[data-type=embed]")
            ? block
            : block.querySelector("[data-type=embed]");
          return embed ? `embed:${embed.getAttribute("data-target")}` : (block.textContent ?? "");
        })
        .filter((text) => text.trim() !== ""),
    );

  const attachmentNames = () =>
    page.evaluate(async () => {
      const { host } = (window as any).__lydie;
      const rows = await host.backend.query("attachment.list", {
        workspaceId: host.app.workspace.workspaceId,
      });
      return rows.map((row: { filename: string }) => row.filename).sort();
    });

  // Dispatches what the browser sends for a paste or a drop of real files.
  async function transfer(
    kind: "paste" | "drop" | "dragover",
    selector: string,
    files: { name: string; type: string; base64: string }[],
    data: Record<string, string> = {},
    at: "top" | "bottom" = "bottom",
  ) {
    return page.evaluate(
      ({ kind, selector, files, data, at }) => {
        const transfer = new DataTransfer();
        for (const file of files) {
          const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
          transfer.items.add(new File([bytes], file.name, { type: file.type }));
        }
        for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
        const target = document.querySelector(selector)!;
        const box = target.getBoundingClientRect();
        const init = { bubbles: true, cancelable: true };
        const event =
          kind === "paste"
            ? new ClipboardEvent("paste", { ...init, clipboardData: transfer })
            : new DragEvent(kind, {
                ...init,
                dataTransfer: transfer,
                clientX: box.left + 4,
                clientY: at === "top" ? box.top + 2 : box.bottom - 2,
              });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      },
      { kind, selector, files, data, at },
    );
  }

  const focusedEditor = "[data-testid=tab-view][data-focused] .ProseMirror";

  test("a pasted screenshot is uploaded where the caret is; text that comes with a picture of it pastes the text", async () => {
    await note("Pasted", "first", "second");
    await page.keyboard.press("Enter");
    await transfer(
      "paste",
      focusedEditor,
      [{ name: "image.png", type: "image/png", base64: PNG }],
      {
        "text/html": "<p>Quarterly plan</p>",
        "text/plain": "Quarterly plan",
      },
    );
    await activeEditor(page).getByText("Quarterly plan").waitFor();
    expect(await blocks()).toEqual(["first", "second", "Quarterly plan"]);
    expect(await attachmentNames()).toEqual([]);

    // The caret at the end of "first".
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("End");
    // The paste reads ProseMirror's selection, which takes the browser's caret move only on the
    // next selectionchange: wait for the editor state, not the DOM.
    await until(
      () =>
        page.evaluate((selector) => {
          const { $from, empty } = (document.querySelector(selector) as any).editor.state.selection;
          return empty && $from.parent.textContent === "first" && $from.parentOffset === 5;
        }, focusedEditor),
      3000,
      "caret at the end of first",
    );
    await transfer("paste", focusedEditor, [{ name: "image.png", type: "image/png", base64: PNG }]);
    await until(
      async () =>
        JSON.stringify(await blocks()) ===
        JSON.stringify(["first", "embed:image.png", "second", "Quarterly plan"]),
      5000,
      "image between first and second",
    );
    await activeEditor(page).locator("img[alt='image.png']").waitFor();
    expect(await attachmentNames()).toEqual(["image.png"]);
  });

  test("a second image.png pasted while the first is stored gets a name of its own", async () => {
    await note("Screenshots", "text");
    const screenshot = [{ name: "image.png", type: "image/png", base64: PNG }];
    await transfer("paste", focusedEditor, screenshot);
    await transfer("paste", focusedEditor, screenshot);
    await activeEditor(page).locator("img[alt='image 2.png']").waitFor();
    await activeEditor(page).locator("img[alt='image.png']").waitFor();
    expect(await attachmentNames()).toEqual(["image 2.png", "image.png"]);
    expect((await blocks()).filter((b) => b.startsWith("embed:")).sort()).toEqual([
      "embed:image 2.png",
      "embed:image.png",
    ]);
  });

  test("files dropped on a page land between the blocks under the pointer", async () => {
    await note("Dropped", "alpha", "beta", "gamma");
    const handled = await transfer(
      "drop",
      `${focusedEditor} > :nth-child(1)`,
      [
        { name: "one.png", type: "image/png", base64: PNG },
        { name: "two.png", type: "image/png", base64: PNG },
      ],
      {},
      "bottom",
    );
    expect(handled).toBeTrue();
    await activeEditor(page).locator("img[alt='two.png']").waitFor();
    expect(await blocks()).toEqual(["alpha", "embed:one.png", "embed:two.png", "beta", "gamma"]);

    // The upper half of a block: before it.
    await transfer(
      "drop",
      `${focusedEditor} > p:last-child`,
      [{ name: "three.png", type: "image/png", base64: PNG }],
      {},
      "top",
    );
    await activeEditor(page).locator("img[alt='three.png']").waitFor();
    expect(await blocks()).toEqual([
      "alpha",
      "embed:one.png",
      "embed:two.png",
      "beta",
      "embed:three.png",
      "gamma",
    ]);
  });

  test("a file dropped beside the editor does not replace the app", async () => {
    await note("Stays", "text");
    const where = page.url();
    const file = [{ name: "stray.pdf", type: "application/pdf", base64: btoa("%PDF-1.4") }];
    // The browser opens a file whose dragover and drop nobody cancels.
    expect(await transfer("dragover", "[data-testid=app-shell]", file)).toBeTrue();
    expect(await transfer("drop", "[data-testid=app-shell]", file)).toBeTrue();
    expect(page.url()).toBe(where);
    expect(await attachmentNames()).toEqual([]);
  });
});
