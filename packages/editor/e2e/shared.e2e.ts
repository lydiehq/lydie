// Two people on one shared page, each in a tab of a real browser. BROWSER=webkit runs the other engine.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { chromium, webkit } from "playwright";
import type { Browser } from "playwright";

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
