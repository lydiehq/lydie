// Two people on one shared page, each in a tab of a real browser. BROWSER=webkit runs the other engine.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { chromium, webkit } from "playwright";
import type { Browser, Page } from "playwright";

import type { Room } from "./room";

declare const room: Room;

let server: Bun.Subprocess;
let browser: Browser;
let url = "";

beforeAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  server = Bun.spawn([process.execPath, "./e2e/room.html", "--port", "0"], {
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

test("a page emptied right after it was opened is empty for the other person, and after a reload", async () => {
  const context = await browser.newContext();
  const tab = async () => {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => "room" in window);
    return page;
  };
  const theirs = await tab();
  await theirs.evaluate(() => {
    room.write(["One", "Two"]);
    room.open();
  });
  const arrived = () => room.words().join() === "One,Two";
  const mine = await tab();
  await mine.evaluate(() => room.join());
  await mine.waitForFunction(arrived);
  await mine.evaluate(() => room.open());
  await mine.waitForFunction(() => room.shown() === "OneTwo");
  await mine.locator(".ProseMirror").focus();
  await mine.keyboard.press("ControlOrMeta+a");
  await mine.keyboard.press("ControlOrMeta+a");
  await mine.keyboard.press("Backspace");
  await mine.waitForFunction(() => room.shown() === "");
  await theirs.waitForFunction(() => room.words().join("") === "" && room.shown() === "");

  await mine.reload();
  await mine.waitForFunction(() => "room" in window);
  await mine.evaluate(() => {
    room.join();
    room.open();
  });
  await mine.waitForFunction(() => room.words().length > 0 && room.shown() !== null);
  expect(await mine.evaluate(() => room.shown())).toBe("");
  await context.close();
});

// Only Chromium has an input method a driver can use.
for (const [where, line, at, text, wanted] of [
  ["in another line", 0, 0, "X", "XOne|Two感 here"],
  ["at the start of the line", 1, 0, "X", "One|XTwo感 here"],
  ["at the end of the line", 1, 10, "X", "One|Two感 hereX"],
  ["right before what it shows", 1, 3, "X", "One|TwoX感 here"],
  ["right after what it shows", 1, 5, "X", "One|Two感X here"],
] as const)
  // Beside the composed text prosemirror-view draws the line again, and the browser drops the composition.
  (where.startsWith("right") ? test.failing : test).skipIf(process.env.BROWSER === "webkit")(
    `an input method goes on when someone else writes ${where}`,
    async () => {
      const context = await browser.newContext();
      const tab = async () => {
        const page = await context.newPage();
        await page.goto(url);
        await page.waitForFunction(() => "room" in window);
        return page;
      };
      const theirs = await tab();
      await theirs.evaluate(() => {
        room.write(["One", "Two here"]);
        room.open();
      });
      const mine = await tab();
      await mine.evaluate(() => room.join());
      await mine.waitForFunction(() => room.words().join() === "One,Two here");
      await mine.evaluate(() => room.open());
      await mine.waitForFunction(() => room.shown() === "OneTwo here");
      await mine.bringToFront();
      await mine.evaluate(() => room.caret(9));
      const keyboard = await context.newCDPSession(mine);
      const show = (shown: string) =>
        keyboard.send("Input.imeSetComposition", {
          text: shown,
          selectionStart: shown.length,
          selectionEnd: shown.length,
        });
      await keyboard.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "Process",
        windowsVirtualKeyCode: 229,
      });
      await show("か");
      await show("かん");
      await theirs.waitForFunction(() => room.words()[1] === "Twoかん here");
      await theirs.evaluate((given) => room.insert(...given), [line, at, text] as [
        number,
        number,
        string,
      ]);
      await mine.waitForFunction(() => room.words().join("").includes("X"));
      await mine.waitForTimeout(100);
      await show("感");
      await keyboard.send("Input.insertText", { text: "感" });
      await mine.waitForTimeout(200);
      expect((await mine.evaluate(() => room.words())).slice(0, 2).join("|")).toBe(wanted);
      expect((await theirs.evaluate(() => room.words())).slice(0, 2).join("|")).toBe(wanted);
      await context.close();
    },
  );

// A click tells the editor where the caret is a moment later; a key before that goes elsewhere.
async function clickInto(page: Page, line: number, at: number) {
  await page.locator(".ProseMirror p").nth(line).click();
  await page.waitForFunction((place) => room.caretIn()?.join() === place, `${line},${at}`);
}

for (const [when, made, pause] of [
  ["a line one of them just made, at the same moment", "new", 0],
  ["a line one of them just made, one a second after the other", "new", 1000],
  ["a line that was emptied, at the same moment", "emptied", 0],
  ["a line with text at the same moment", "text", 0],
] as const)
  test(`two people who click into ${when} and type: both words stay whole`, async () => {
    const context = await browser.newContext();
    const tab = async () => {
      const page = await context.newPage();
      await page.goto(url);
      await page.waitForFunction(() => "room" in window);
      return page;
    };
    const one = await tab();
    await one.evaluate(() => {
      room.write(["start", "end"]);
      room.open();
    });
    await one.waitForFunction(() => room.shown() === "startend");
    await clickInto(one, 0, 5);
    await one.keyboard.press("Enter");
    if (made !== "new") await one.keyboard.type("note: ");
    if (made === "emptied")
      for (let letter = 0; letter < 6; letter++) await one.keyboard.press("Backspace");
    const text = made === "text" ? "note: " : "";
    const before = ["start", text, "end"].join("|");
    const two = await tab();
    await two.evaluate(() => room.join());
    await two.waitForFunction((lines) => room.words().join("|") === lines, before);
    await two.evaluate(() => room.open());
    await two.waitForFunction(() => room.shown()?.endsWith("end"));
    for (const page of [one, two]) {
      await page.bringToFront();
      await clickInto(page, 1, text.length);
      expect(await page.evaluate(() => room.words().join("|"))).toBe(before);
      await page.evaluate(() => room.slow(30, 80));
    }
    await Promise.all([
      one.keyboard.type("abcdefgh", { delay: 90 }),
      two.waitForTimeout(pause).then(() => two.keyboard.type("ABCDEFGH", { delay: 90 })),
    ]);
    await one.waitForTimeout(400);
    const shown = await Promise.all([one, two].map((page) => page.evaluate(() => room.words()[1])));
    expect([`${text}abcdefghABCDEFGH`, `${text}ABCDEFGHabcdefgh`]).toContain(shown[0]!);
    expect(shown[1]).toBe(shown[0]!);
    await context.close();
  });
