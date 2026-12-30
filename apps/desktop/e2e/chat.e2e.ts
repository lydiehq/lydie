// A chat with an agent in the desktop app: "New chat" opens a tab of its own, a message starts the
// agent (a scripted one, LYDIE_AGENTS), and the chat is kept apart from the notes.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Locator, Page } from "playwright-core";

import { closeDialogs } from "./dialogs.ts";
import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");
const webDist = resolve(import.meta.dirname, "../../web/.e2e/desktop");
const webBuild = join(webDist, "index.html");
const fakeAgent = resolve(import.meta.dirname, "../../../packages/agents/test/fake-agent.ts");

let base: string;
let folder: string;
let app: ElectronApplication;
let page: Page;

// The scripted agent waits after the first input of a "write" or "rewrite" call until the test
// lets it go on, so the moment in between can be looked at.
const release = (step: "write" | "rewrite") => writeFile(join(base, "hold", step), "");

// Each key typed after "@" lists again. The list for "N" leads with "Trip to Lisbon"'s "Plan" and
// has Note further down, so wait for Note to lead before Enter takes the first.
const noteLeads = (view: Locator) =>
  view
    .getByRole("listbox", { name: "Mention a page" })
    .getByRole("option")
    .first()
    .filter({ hasText: /^Note/ })
    .waitFor({ timeout: ANSWER_MS });

// The agent is a process that starts with the first message, and a busy runner takes its time.
const ANSWER_MS = 40_000;

// The app on the test's folder, offering the scripted agent.
const launch = () =>
  electron.launch({
    executablePath: electronBinary,
    args: [mainScript, `--open-folder=${folder}`],
    env: launchEnv({
      LYDIE_USER_DATA: join(base, "user-data"),
      LYDIE_WEB_DIST: webDist,
      // Agents are looked for on the login shell's PATH, and a person's own shell can be slow.
      SHELL: "/bin/sh",
      LYDIE_AGENTS: JSON.stringify([
        {
          id: "fake",
          name: "Fake",
          // This test runs in Bun, which runs the agent's TypeScript as it is.
          command: process.execPath,
          args: [fakeAgent],
          env: { FAKE_HOLD_DIR: join(base, "hold") },
          signIn: "",
        },
      ]),
    }),
  });

if (!existsSync(webBuild)) throw new Error("No web build: run `bun run test:e2e`, which makes it");

describe("a chat with an agent", () => {
  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-chat-")));
    folder = join(base, "vault");
    await mkdir(folder, { recursive: true });
    await mkdir(join(base, "hold"));
    await writeFile(join(folder, "Note.md"), "A note.\n");
    app = await launch();
    page = await app.firstWindow();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    // Chats is off until turned on. The sidebar offers it, as the agent's command is on this
    // computer, and leads to its page in Settings; the switch there reloads the window.
    const offer = page.getByTestId("chats-offer");
    await offer.getByText("Use Fake in Lydie").waitFor({ timeout: 30_000 });
    // One notice at a time: the beta notice waits behind it.
    const beta = page.getByTestId("beta-notice");
    expect(await beta.count()).toBe(1);
    expect(await beta.isVisible()).toBe(false);
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-offer.png") });
    await offer.getByRole("button", { name: "Set up" }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByText("On this computer.", { exact: true }).waitFor({ timeout: 10_000 });
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-settings.png") });
    await settings.getByRole("switch", { name: "Chats with agents" }).click({ force: true });
    await page.getByTestId("sidebar").getByRole("button", { name: "New chat" }).waitFor({
      state: "attached",
      timeout: 30_000,
    });
    expect(await offer.count()).toBe(0);
    await beta.waitFor();
  });

  afterAll(async () => {
    await app?.close();
    await rm(base, { recursive: true, force: true });
  });

  afterEach(async () => {
    await closeDialogs(page, "chat", app);
  });

  it("starts from the home page's box, and is a tab of its own with a row in the sidebar", async () => {
    // "New chat" is the home page: the box to ask, and under it where the person was.
    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("chats.new"));
    const view = page.locator("[data-testid=tab-view][data-focused]");
    const message = view.getByRole("textbox", { name: "Message" });
    await message.waitFor({ timeout: ANSWER_MS });
    await view.getByRole("heading", { name: "Jump back in" }).waitFor();
    // Nothing exists until something is said.
    expect(await page.getByTestId("sidebar").getByRole("link", { name: /chat/i }).count()).toBe(0);
    // Things to ask, to start from: one click writes it into the box.
    await view.getByRole("list", { name: "Things to ask" }).getByRole("button").first().click();
    expect(await message.inputValue()).toBe("Tidy my inbox into the pages where things belong");
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-start.png") });
    await message.fill("tool use please");
    await message.press("Enter");

    // What was said, in order, and the box ready for the next message.
    await view.getByText("tool use please", { exact: true }).waitFor({ timeout: ANSWER_MS });
    await view.getByText("Looking.").waitFor({ timeout: ANSWER_MS });
    await view.getByText("Found it.").waitFor({ timeout: ANSWER_MS });
    await view.getByRole("button", { name: "Send" }).waitFor();
    expect(await message.inputValue()).toBe("");

    // The chat is named after the first message, in the sidebar's own section under the pages.
    const chats = page.getByTestId("sidebar").getByRole("list", { name: "Chats" });
    await chats.getByRole("link", { name: "tool use please" }).waitFor();
    expect(await view.getByRole("textbox", { name: "Chat title" }).inputValue()).toBe(
      "tool use please",
    );
    // It is not a page: the folder has the note it had, and the tree shows no chat.
    expect((await readdir(folder)).filter((name) => !name.startsWith("."))).toEqual(["Note.md"]);
    expect(
      await page
        .getByRole("tree", { name: "Documents" })
        .getByRole("treeitem")
        .filter({ hasText: "tool use please" })
        .count(),
    ).toBe(0);
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat.png") });
  });

  it("follows the agent: the page it writes opens beside the chat and its text is revealed", async () => {
    const chat = page.locator("[data-testid=tab-view][data-focused]");
    const message = chat.getByRole("textbox", { name: "Message" });
    await message.fill("write Trip to Lisbon");
    await message.press("Enter");

    // The page has a tab while the agent is still writing it: the title, and no text yet.
    const writing = page.locator("[aria-busy=true]").filter({ hasText: "Trip to Lisbon" });
    await writing.waitFor({ timeout: ANSWER_MS });
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-writing.png") });
    await release("write");

    // Then the tab is the page itself, in a second pane, with what the agent wrote.
    const written = page
      .locator("[data-testid=tab-view]:not([data-focused]) [data-doc-content]")
      .filter({ hasText: "First the old town, then the river." });
    await written.waitFor({ timeout: ANSWER_MS });
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-revealing.png") });
    const disk = await readFile(join(folder, "Trip to Lisbon.md"), "utf8");
    expect(disk).toContain("- Tram 28");

    // The chat kept the focus, says what it did and links the page.
    await chat.getByText("I wrote Trip to Lisbon.").waitFor();
    await chat
      .getByRole("list", { name: "Pages it changed" })
      .getByText("Trip to Lisbon")
      .waitFor();
    await chat
      .getByText(/^Worked for \d+ s · 1 step$/)
      .last()
      .waitFor();
    // One tab beside the chat: the placeholder's became the page.
    const tabs = await page.evaluate(() => {
      const layout = (window as any).__lydie.host.layout.getState();
      return layout.windows[0].root.children.map((group: any) => group.tabs.length);
    });
    expect(tabs).toEqual([1, 1]);
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-followed.png") });
  });

  it("passes the person's answer and the model they picked on to the agent", async () => {
    const view = page.locator("[data-testid=tab-view][data-focused]");
    const message = view.getByRole("textbox", { name: "Message" });
    await message.fill("ask me first");
    await message.press("Enter");
    const asks = view.getByRole("region", { name: "The agent asks" });
    await asks.getByText("Create a page").waitFor({ timeout: ANSWER_MS });
    await asks.getByRole("button", { name: "Allow" }).click();
    await view.getByText("answer:yes").waitFor({ timeout: ANSWER_MS });

    // The models are the ones the agent offers once it has started.
    const model = view.getByRole("button", { name: /Model/ });
    await model.click();
    await page.getByRole("option", { name: "Smart" }).click();
    await message.fill("model?");
    await message.press("Enter");
    await view.getByText("model:smart").waitFor({ timeout: ANSWER_MS });
  });

  it("points the agent at a page with @, and says how full the agent is", async () => {
    const view = page.locator("[data-testid=tab-view][data-focused]");
    const message = view.getByRole("textbox", { name: "Message" });
    await message.pressSequentially("echo @No");
    // Pages found by what was typed after the @; Enter takes the first.
    await noteLeads(view);
    await message.press("Enter");
    expect(await message.inputValue()).toBe("echo @Note ");
    await message.press("Enter");
    // The agent was given the page's id; the message reads as it was written.
    await view
      .getByText(/The pages mentioned above with @: \| - "Note" \(page id [0-9a-f-]{36}\)/)
      .waitFor({ timeout: ANSWER_MS });
    await view.getByText("echo @Note", { exact: true }).waitFor();
    // What the agent reports of itself: the plan it runs on and how much of its context is used.
    await view.getByText("Fake Plus").waitFor();
    await view.getByLabel("25% of its context used").waitFor();
  });

  it("shows an edit where it happens: the page opens, the old passage gives way to the new", async () => {
    const view = page.locator("[data-testid=tab-view][data-focused]");
    const message = view.getByRole("textbox", { name: "Message" });
    await message.pressSequentially("rewrite @No");
    await noteLeads(view);
    await message.press("Enter");
    expect(await message.inputValue()).toBe("rewrite @Note ");
    // Whether the old passage was seen dimmed over the new one, at any moment from here on.
    await page.evaluate(() => {
      const w = window as any;
      w.__ghost = false;
      new MutationObserver(() => {
        if (document.querySelector("[data-testid=agent-edit-ghost]")) w.__ghost = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await message.press("Enter");
    // The page is beside the chat as soon as the edit names it, before it changes.
    const beside = page.locator("[data-testid=tab-view]:not([data-focused]) [data-doc-content]");
    await beside.getByText("A note.").waitFor({ timeout: ANSWER_MS });
    await release("rewrite");
    await beside
      .getByText("A note, rewritten to be longer than it was.")
      .waitFor({ timeout: ANSWER_MS });
    expect(await page.evaluate(() => (window as any).__ghost)).toBe(true);
    await view.getByText("I rewrote it.").waitFor();
    // The copy of the old passage is gone again.
    await page.getByTestId("agent-edit-ghost").waitFor({ state: "detached" });
  });

  it("asks from anywhere about the open page, in a chat that docks in the corner", async () => {
    await page
      .getByRole("tree", { name: "Documents" })
      .getByRole("treeitem", { name: /^Note/ })
      .click();
    await page.locator("[data-testid=tab-view][data-focused] [data-doc-content]").waitFor();
    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("chats.ask"));
    const ask = page.getByRole("dialog", { name: "Ask an agent" });
    const message = ask.getByRole("textbox", { name: "Message" });
    // The box starts with the open page mentioned.
    await message.waitFor();
    await poll(
      () => message.inputValue(),
      (value) => value === "@Note ",
      5000,
    );
    await message.pressSequentially("echo this");
    await message.press("Enter");
    await ask.waitFor({ state: "detached" });
    const small = page
      .getByRole("region", { name: "Docked chats" })
      .getByRole("region", { name: "@Note echo this" });
    await small.getByText(/"Note" \(page id/).waitFor({ timeout: ANSWER_MS });
    await small.getByRole("button", { name: "Remove from the corner" }).click();
    // Back to the chat the earlier tests use.
    await page
      .getByTestId("sidebar")
      .getByRole("list", { name: "Chats" })
      .getByRole("link", { name: "tool use please" })
      .click();
    await page
      .locator("[data-testid=tab-view][data-focused]")
      .getByRole("textbox", { name: "Chat title" })
      .waitFor();
  });

  it("shrinks into the window's corner, where it keeps working over the pages", async () => {
    const view = page.locator("[data-testid=tab-view][data-focused]");
    await view.getByRole("button", { name: "Minimize" }).click();
    // The tab is the home page again; the chat is a small window in the corner.
    await view.getByRole("heading", { name: "Jump back in" }).waitFor();
    const corner = page.getByRole("region", { name: "Docked chats" });
    const small = corner.getByRole("region", { name: "tool use please" });
    await small.getByText("model:smart").waitFor();
    const message = small.getByRole("textbox", { name: "Message" });
    await message.fill("slow");
    await message.press("Enter");
    await small.getByText("one two").waitFor({ timeout: ANSWER_MS });
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat-docked.png") });

    // Dragged by its top left corner, it grows up and to the left, and stays that size.
    const before = (await small.boundingBox())!;
    await page.mouse.move(before.x + 7, before.y + 7);
    await page.mouse.down();
    await page.mouse.move(before.x - 53, before.y - 33, { steps: 4 });
    await page.mouse.up();
    await poll(
      async () => (await small.boundingBox())!.width,
      (width) => Math.round(width - before.width) === 60,
      5000,
    );
    const after = (await small.boundingBox())!;
    expect(Math.round(after.width - before.width)).toBe(60);
    // It grows as far as the window lets it (the dock keeps 96 px free): CI's window is short.
    const room = (await page.evaluate(() => window.innerHeight)) - 96 - before.height;
    expect(Math.round(after.height - before.height)).toBe(Math.min(40, Math.round(room)));
    expect(Math.round(after.x + after.width)).toBe(Math.round(before.x + before.width));

    // Closed to its bar, opened again, and back to a tab.
    await small.getByRole("button", { name: "Minimize" }).click();
    await corner.getByRole("button", { name: "tool use please" }).click();
    await small.getByRole("button", { name: "Open as a tab" }).click();
    await corner.waitFor({ state: "detached" });
    await page
      .locator("[data-testid=tab-view][data-focused]")
      .getByRole("textbox", { name: "Chat title" })
      .waitFor();
  });

  it("is still there after the app restarts, and can be deleted", async () => {
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    const chats = page.getByTestId("sidebar").getByRole("list", { name: "Chats" });
    await chats.getByRole("link", { name: "tool use please" }).click();
    const view = page.locator("[data-testid=tab-view][data-focused]");
    await view.getByText("answer:yes").waitFor({ timeout: ANSWER_MS });
    await view.getByText("Found it.").waitFor();

    // The chat becomes a page when asked: a copy among the notes, opened in a new tab.
    await view.getByRole("button", { name: "Save as page" }).click();
    const saved = await poll(
      () => readFile(join(folder, "tool use please.md"), "utf8").catch(() => ""),
      (text) => text.includes("answer:yes"),
      10_000,
    );
    expect(saved).toContain("> tool use please\n\nLooking.\n\nFound it.");
    // The page's tab opens once the page has loaded, which can be after the file is written. A
    // click on the chat before that does nothing (it is the open tab), and the page ends in front.
    await view.getByTestId("doc-view").waitFor();
    await chats.getByRole("link", { name: "tool use please" }).click();

    await view.getByRole("button", { name: "Delete chat" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete chat" }).click();
    await chats.getByRole("link", { name: "tool use please" }).waitFor({ state: "detached" });
  });
});
