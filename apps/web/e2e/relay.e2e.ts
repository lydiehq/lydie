// The app's editor over `@lydie/relay` (`?relay=`): browsers with a page of the same id each, and a
// relay for tests between them.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { TestRelay } from "@lydie/relay/testing";
import type { BrowserContext, Page } from "playwright";

import { activeEditor, MOD, startServer, watchErrors } from "./helpers.ts";
import type { Server } from "./helpers.ts";
import { enter, move, openShared } from "./relay-page.ts";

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

const paragraph = (page: Page, text: string) =>
  activeEditor(page).locator("p").filter({ hasText: text });
const caret = (page: Page, name: string) =>
  activeEditor(page).locator(".collaboration-carets__label").filter({ hasText: name });

// The page's lines, without the name flags of other people's carets.
const lines = (page: Page) =>
  activeEditor(page).evaluate((editor) => {
    const copy = editor.cloneNode(true) as HTMLElement;
    for (const flag of copy.querySelectorAll(".collaboration-carets__caret")) flag.remove();
    return [...copy.querySelectorAll("p")].map((p) => p.textContent?.replaceAll("\u2060", ""));
  });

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

test("someone who may only read cannot go on typing, and nobody gets what they typed", async () => {
  start();
  const ada = await join("Ada");
  await enter(ada);
  await ada.keyboard.type("Read this.");
  relay.setReadOnly("Vera", doc);
  const vera = await join("Vera");
  await paragraph(vera, "Read this.").waitFor();
  await enter(vera);
  await vera.keyboard.type("x");
  await vera.locator(".ProseMirror[contenteditable=false]").waitFor();

  await ada.keyboard.type(" And this.");
  await paragraph(vera, "And this.").waitFor();
  expect(await lines(ada)).toEqual(["Read this. And this."]);
});
