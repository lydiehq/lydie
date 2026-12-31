// What a mouse does in Lydie's web editor, in a real browser: the recordings only have the selections a mouse
// ends in, set by the engine. BROWSER=webkit runs the other engine.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { chromium, webkit } from "playwright";
import type { Browser, Page } from "playwright";

import type { Mouse } from "./mouse";

declare const mouse: Mouse;

const FIRST = "First line of words to select";
const SECOND = "Second line here ";
const TABLE = "cell A1 cell A2 cell A3 cell B1 cell B2 cell B3 cell C1 cell C2 cell C3";
const LIST = "item one item two";
const LAST = "Last line of the page";

let server: Bun.Subprocess;
let browser: Browser;
let page: Page;
let url = "";

beforeAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  server = Bun.spawn([process.execPath, "./e2e/mouse.html", "--port", "0"], {
    cwd: join(import.meta.dir, ".."),
    stdout: "pipe",
    stderr: "inherit",
  });
  let said = "";
  for await (const chunk of server.stdout as ReadableStream<Uint8Array>) {
    said += new TextDecoder().decode(chunk);
    if (/http:\/\/\S+/.test(said)) break;
  }
  url = /http:\/\/[\w.:-]+/.exec(said)![0];
  browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

beforeEach(async () => {
  await page?.close();
  page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  await page.goto(url);
  await page.waitForFunction(() => "mouse" in window);
});

type Point = { x: number; y: number };

// `across`: 0 is the words' left edge, 1 their right.
const at = (words: string, across = 0.5): Promise<Point> =>
  page.evaluate(
    ([words, across]) => {
      const texts = document.createTreeWalker(document.querySelector(".ProseMirror")!, 4);
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        const start = node.nodeValue!.indexOf(words);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + words.length);
        const box = range.getBoundingClientRect();
        return {
          x: box.left + box.width * across,
          y: box.top + box.height / 2,
        };
      }
      throw new Error(`"${words}" is not on the page`);
    },
    [words, across] as const,
  );

const move = ({ x, y }: Point) => page.mouse.move(x, y, { steps: 6 });

async function drag(from: Point, to: Point) {
  await move(from);
  await page.mouse.down();
  await move(to);
  await page.mouse.up();
}

// A browser says where the caret went a moment after the click.
async function click({ x, y }: Point) {
  await page.mouse.click(x, y);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
}

const selected = () => page.evaluate(() => mouse.selected());
const blocks = () => page.evaluate(() => mouse.blocks());

// Drags the block these words are in by its handle, to `dy` from the middle of the other's line.
async function dragBlock(words: string, onto: string, dy: number, dx = 300) {
  await move(await at(words));
  const grip = page.locator(".drag-handle").getByText("⠿");
  await grip.waitFor({ state: "visible" });
  const box = (await grip.boundingBox())!;
  await move({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  await page.mouse.down();
  const to = await at(onto);
  await move({ x: to.x + dx, y: to.y - Math.sign(dy) * 4 });
  await move({ x: to.x + dx, y: to.y + dy });
  await page.mouse.up();
}

test("a drag selects what it goes over", async () => {
  await drag(await at("line", 0), await at("select", 1));
  expect(await selected()).toBe("line of words to select");
});

test("a click puts the caret there, two take the word and three the line", async () => {
  const { x, y } = await at("words", 0);
  await click({ x, y });
  expect(await page.evaluate(() => mouse.caret())).toBe("First line of ".length);
  await page.waitForTimeout(600);
  await page.mouse.dblclick(x + 4, y);
  await page.waitForTimeout(50);
  expect((await selected()).trim()).toBe("words");
  await page.waitForTimeout(600);
  await page.mouse.click(x + 4, y, { clickCount: 3 });
  await page.waitForTimeout(50);
  expect(await selected()).toBe(FIRST);
});

test("a drag from cell to cell selects the cells between, also upward", async () => {
  await drag(await at("cell A1"), await at("cell B2"));
  expect(await selected()).toBe("cell A1 cell A2 cell B1 cell B2");
  await drag(await at("cell C3"), await at("cell B2"));
  expect(await selected()).toBe("cell B2 cell B3 cell C2 cell C3");
});

test("cells stay selected when the page was busy during the drag", async () => {
  await page.evaluate(() =>
    document.addEventListener(
      "mousemove",
      ({ buttons }) => {
        const end = performance.now() + (buttons ? 60 : 0);
        while (performance.now() < end);
      },
      true,
    ),
  );
  await drag(await at("cell A1"), await at("cell B2"));
  // What the browser says late comes after the release.
  await page.waitForTimeout(150);
  expect(await selected()).toBe("cell A1 cell A2 cell B1 cell B2");
  await click(await at("cell C3", 0));
  expect(await selected()).toBe("");
});

test("a key right after an arrow key does not replace what was selected on a busy page", async () => {
  await click(await at("First", 0));
  await page.keyboard.press("Shift+ArrowDown");
  await page.waitForFunction(() => mouse.selected().length > 10);
  const before = await blocks();
  await page.evaluate(() => {
    const frame = () => {
      const end = performance.now() + 90;
      while (performance.now() < end);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await Promise.all([page.keyboard.press("ArrowLeft"), page.keyboard.press("Enter")]);
  await page.waitForFunction((count) => mouse.blocks().length > count, before.length);
  expect(await blocks()).toEqual(["", ...before]);
});

test("someone else's change in the middle of a drag moves the selection with its words", async () => {
  await move(await at("line", 0));
  await page.mouse.down();
  await move(await at("words"));
  await page.evaluate(() => mouse.elsewhere("New "));
  await move(await at("select", 1));
  await page.mouse.up();
  expect(await selected()).toBe("line of words to select");
});

test("a page locked in the middle of a drag takes no letters", async () => {
  await move(await at("line", 0));
  await page.mouse.down();
  await move(await at("words"));
  await page.evaluate(() => mouse.editable(false));
  await move(await at("select", 1));
  await page.mouse.up();
  await page.keyboard.type("x");
  expect((await blocks())[0]).toBe(FIRST);
});

async function middleOf(selector: string): Promise<Point> {
  const element = page.locator(selector).first();
  await element.scrollIntoViewIfNeeded();
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
const LINK = '.ProseMirror [data-type="wiki-link"]';

// In a page one may edit, with Mod held.
for (const editable of [false, true]) {
  const where = editable ? "a page one may edit" : "a page that is only read";
  const holding = async (act: () => Promise<void>) => {
    if (editable) await page.keyboard.down("ControlOrMeta");
    await act();
    if (editable) await page.keyboard.up("ControlOrMeta");
  };

  test(`in ${where} a click opens a link to a page, and a drag that ends on it selects`, async () => {
    await page.evaluate((on) => mouse.editable(on), editable);
    const middle = await middleOf(LINK);
    await drag(await at("Second", 0), middle);
    await page.waitForTimeout(50);
    expect(await page.evaluate(() => mouse.opened())).toEqual([]);
    expect(await page.evaluate(() => getSelection()!.toString())).toContain(SECOND.trim());
    await page.waitForTimeout(600);
    await holding(() => click(middle));
    expect(await page.evaluate(() => mouse.opened())).toEqual(["Page"]);
  });

  test(`in ${where} a drag inside a link does not open it, and a hand that shakes does`, async () => {
    await page.evaluate((on) => mouse.editable(on), editable);
    const { x, y } = await middleOf(LINK);
    await holding(() => drag({ x: x - 12, y }, { x: x + 12, y }));
    expect(await page.evaluate(() => mouse.opened())).toEqual([]);
    await page.waitForTimeout(600);
    await holding(() => drag({ x, y }, { x: x + 1, y: y + 1 }));
    expect(await page.evaluate(() => mouse.opened())).toEqual(["Page"]);
  });
}

test("a fold button acts on a click and on a key, and not on a drag to it", async () => {
  const button = '[data-type="callout"] button';
  const middle = await middleOf(button);
  const fold = () => page.evaluate(() => mouse.fold());
  await drag(await at("Last"), middle);
  expect(await fold()).toBe("open");
  await page.waitForTimeout(600);
  await click(middle);
  expect(await fold()).toBe("closed");
  await page.locator(button).first().focus();
  await page.keyboard.press("Enter");
  expect(await fold()).toBe("open");
});

test("the handle moves its block down, up and past others", async () => {
  await dragBlock("First", "Second", 9);
  expect((await blocks()).slice(0, 3)).toEqual([SECOND, FIRST, TABLE]);
  await dragBlock("Last", "Second", -9);
  expect((await blocks()).slice(0, 3)).toEqual([LAST, SECOND, FIRST]);
});

test("the handle moves a table and an item of a list", async () => {
  await dragBlock("cell A2", "Last", 9);
  expect((await blocks()).slice(0, 5)).toEqual([FIRST, SECOND, LIST, LAST, TABLE]);
  await dragBlock("item one", "item two", 9);
  expect((await blocks())[2]).toBe("item two item one");
});

test("a block dropped at another's edge goes beside it", async () => {
  await dragBlock("First", "Last", 9, 0);
  expect((await blocks())[3]).toBe(`(${FIRST} + ${LAST})`);
});

test("the handle of one of the selected blocks moves them all", async () => {
  const [first, second] = [await at("First"), await at("Second")];
  await click(second);
  await page.keyboard.press("Escape");
  await page.keyboard.down("Shift");
  await click(first);
  await page.keyboard.up("Shift");
  await dragBlock("Second", "Last", 9);
  expect((await blocks()).slice(0, 5)).toEqual([TABLE, LIST, LAST, FIRST, SECOND]);
});

test("the button beside the handle does not drag", async () => {
  await move(await at("First"));
  const add = page.getByRole("button", { name: "Add block" });
  await add.waitFor({ state: "visible" });
  const box = (await add.boundingBox())!;
  const to = await at("Last");
  await drag(
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    { x: to.x + 300, y: to.y + 9 },
  );
  expect((await blocks()).slice(0, 5)).toEqual([FIRST, SECOND, TABLE, LIST, LAST]);
});
