// The app's editor over `@lydie/relay` (`?relay=`): browsers with a page of the same id each, and a
// relay for tests between them.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { TestRelay } from "@lydie/relay/testing";
import type { BrowserContext, Page } from "playwright";

import { activeEditor, MOD, startServer, watchErrors } from "./helpers.ts";
import type { Server } from "./helpers.ts";
import { caret, enter, isEditable, lines, move, openShared, paragraph } from "./relay-page.ts";

let server: Server;
let relay: TestRelay;
let wire: ReturnType<TestRelay["serve"]>;
let doc: string;
const contexts: BrowserContext[] = [];
const errors: string[][] = [];

beforeAll(async () => {
  server = await startServer();
});
afterAll(() => server?.stop());

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  wire.stop();
  // A relay that is cut off refuses the connection, which the browser reports by itself.
  const unexpected = errors.splice(0).flat();
  expect(unexpected.filter((text) => !text.startsWith("WebSocket connection to"))).toEqual([]);
});

function start() {
  relay = new TestRelay();
  wire = relay.serve();
  doc = crypto.randomUUID();
}

async function join(user: string): Promise<Page> {
  const { context, page } = await openShared(server.url, wire.url, user, doc);
  contexts.push(context);
  errors.push(watchErrors(page));
  return page;
}

test("what one types the other sees, both in one paragraph at once, with each other's carets", async () => {
  start();
  const [ada, bob] = [await join("Ada"), await join("Bob")];
  await enter(ada);
  await ada.keyboard.type("middle");
  await paragraph(bob, "middle").waitFor();
  await enter(bob);
  await move(bob, "End");
  await bob.keyboard.type("!");
  await paragraph(ada, "middle!").waitFor();

  await caret(bob, "Ada").waitFor();
  await caret(ada, "Bob").waitFor();

  await move(ada, "Home");
  await Promise.all([
    ada.keyboard.type("from the start ", { delay: 5 }),
    bob.keyboard.type(" to the end", { delay: 5 }),
  ]);
  for (const page of [ada, bob]) {
    await page.waitForFunction(
      (text) =>
        document
          .querySelector("[data-testid=tab-view][data-focused] [data-doc-content]")
          ?.textContent?.includes(text),
      "from the start ",
    );
  }
  await paragraph(ada, "to the end").waitFor();
  await paragraph(bob, "to the end").waitFor();
  expect(await lines(ada)).toEqual(["from the start middle! to the end"]);
  expect(await lines(bob)).toEqual(["from the start middle! to the end"]);

  await move(ada, "Shift+End");
  await activeEditor(bob).locator(".ProseMirror-yjs-selection").first().waitFor();
  await ada.close();
  await caret(bob, "Ada").waitFor({ state: "detached", timeout: 10_000 });
  await activeEditor(bob).locator(".ProseMirror-yjs-selection").waitFor({ state: "detached" });
});

test("bold, a list item and a split paragraph arrive as they were made", async () => {
  start();
  const [ada, bob] = [await join("Ada"), await join("Bob")];
  await enter(ada);
  await ada.keyboard.type("plain ");
  await ada.keyboard.press(`${MOD}+b`);
  await ada.keyboard.type("strong");
  await ada.keyboard.press(`${MOD}+b`);
  await ada.keyboard.press("Enter");
  await ada.keyboard.type("firstsecond");
  for (let i = 0; i < "second".length; i++) await move(ada, "ArrowLeft");
  await ada.keyboard.press("Enter");
  await move(ada, "End");
  await ada.keyboard.press("Enter");
  await ada.keyboard.type("- item one");
  await ada.keyboard.press("Enter");
  await ada.keyboard.type("item two");

  const editor = activeEditor(bob);
  await editor.locator("ul > li").filter({ hasText: "item two" }).waitFor();
  await editor.locator("p strong").getByText("strong", { exact: true }).waitFor();
  expect(await lines(bob)).toEqual(["plain strong", "first", "second", "item one", "item two", ""]);
  expect(await lines(ada)).toEqual(await lines(bob));
});

test("what is typed offline arrives once, also after a reload", async () => {
  start();
  const [ada, bob] = [await join("Ada"), await join("Bob")];
  await enter(ada);
  await ada.keyboard.type("Online.");
  await paragraph(bob, "Online.").waitFor();

  relay.cut("Ada");
  await caret(ada, "Bob").waitFor({ state: "detached" });
  await ada.keyboard.type(" Offline.");
  relay.restore("Ada");
  await paragraph(bob, "Offline.").waitFor();
  expect(await lines(bob)).toEqual(["Online. Offline."]);

  relay.cut("Ada");
  await ada.keyboard.type(" Before the reload.");
  await ada.reload();
  await paragraph(ada, "Before the reload.").waitFor();
  expect(await lines(bob)).toEqual(["Online. Offline."]);
  relay.restore("Ada");
  await paragraph(bob, "Before the reload.").waitFor();
  expect(await lines(bob)).toEqual(["Online. Offline. Before the reload."]);
  expect(await lines(ada)).toEqual(await lines(bob));
});

test("someone who may only read finds the page read-only before a key is pressed, until they may write", async () => {
  start();
  const ada = await join("Ada");
  await enter(ada);
  await ada.keyboard.type("Read this.");
  relay.setLevel("Vera", doc, "view");
  const vera = await join("Vera");
  expect(await isEditable(vera)).toBe(false);
  await paragraph(vera, "Read this.").click();
  await vera.keyboard.type("x");
  await ada.keyboard.type(" And this.");
  await paragraph(vera, "And this.").waitFor();
  expect(await lines(vera)).toEqual(["Read this. And this."]);
  expect(relay.refusals).toBe(0);

  relay.setLevel("Vera", doc, "edit");
  await vera.locator(".ProseMirror[contenteditable=true]").waitFor();
  await enter(vera);
  await move(vera, "End");
  await vera.keyboard.type(" Vera too.");
  await paragraph(ada, "Vera too.").waitFor();
  expect(await lines(ada)).toEqual(["Read this. And this. Vera too."]);
});

test("what was typed offline by someone who lost the right to is taken out, and the page goes on", async () => {
  start();
  const [ada, vera] = [await join("Ada"), await join("Vera")];
  await enter(ada);
  await ada.keyboard.type("Shared.");
  await paragraph(vera, "Shared.").waitFor();
  relay.cut("Vera");
  await caret(vera, "Ada").waitFor({ state: "detached" });
  await enter(vera);
  await move(vera, "End");
  await vera.keyboard.type(" Mine alone.");
  await paragraph(vera, "Mine alone.").waitFor();
  relay.setLevel("Vera", doc, "view");
  relay.restore("Vera");
  await paragraph(vera, "Mine alone.").waitFor({ state: "detached" });
  // The editor is a new one, over the page as the others have it.
  await ada.keyboard.type(" Still here.");
  await paragraph(vera, "Still here.").waitFor();
  expect(await lines(vera)).toEqual(["Shared. Still here."]);
  expect(await lines(ada)).toEqual(await lines(vera));
  expect(await isEditable(vera)).toBe(false);
});

test("someone whose connection breaks is gone from the page at once", async () => {
  start();
  const [ada, bob] = [await join("Ada"), await join("Bob")];
  await enter(ada);
  await ada.keyboard.type("Here.");
  await caret(bob, "Ada").waitFor();
  relay.cut("Ada");
  // By itself a caret stays for 30 seconds after its last word.
  await caret(bob, "Ada").waitFor({ state: "detached", timeout: 5_000 });
});
