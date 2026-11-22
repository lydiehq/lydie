// A chat with an agent in the desktop app: "New chat" makes a page, a message starts the agent
// (a scripted one, LYDIE_AGENTS), and the conversation lands in the page and in its file.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";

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

describe.skipIf(!existsSync(webBuild))("a chat with an agent", () => {
  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-chat-")));
    folder = join(base, "vault");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "Note.md"), "A note.\n");
    app = await electron.launch({
      executablePath: electronBinary,
      args: [mainScript, `--open-folder=${folder}`],
      env: launchEnv({
        LYDIE_USER_DATA: join(base, "user-data"),
        LYDIE_WEB_DIST: webDist,
        LYDIE_AGENTS: JSON.stringify([
          {
            id: "fake",
            name: "Fake",
            // This test runs in Bun, which runs the agent's TypeScript as it is.
            command: process.execPath,
            args: [fakeAgent],
            keyEnv: null,
            signIn: "",
          },
        ]),
      }),
    });
    page = await app.firstWindow();
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  });

  afterAll(async () => {
    await app?.close();
    await rm(base, { recursive: true, force: true });
  });

  it("keeps the conversation in the page and its file", async () => {
    await page.evaluate(() => (window as any).__lydie.host.app.runCommand("chats.new"));
    const view = page.locator("[data-testid=tab-view][data-focused]");
    const message = view.getByRole("textbox", { name: "Message" });
    await message.waitFor({ timeout: 10_000 });
    await message.fill("tool use please");
    await message.press("Enter");

    // The page is named after the first message, under "Chats".
    const file = join(folder, "Chats", "tool use please.md");
    const disk = await poll(
      () => readFile(file, "utf8").catch(() => ""),
      (text) => text.includes("Found it."),
      20_000,
    );
    expect(disk).toContain("chat: fake");
    expect(disk).toContain("> tool use please\n\nLooking.\n\nFound it.");

    // And the open editor shows it, with the box ready for the next message.
    const editor = view.locator("[data-doc-content]");
    await editor.getByText("Found it.").waitFor({ timeout: 10_000 });
    await editor.locator("blockquote").getByText("tool use please").waitFor();
    await view.getByRole("button", { name: "Send" }).waitFor();
    expect(await message.inputValue()).toBe("");
    await page.screenshot({ path: join(tmpdir(), "lydie-desktop-chat.png") });
  });

  it("asks before the agent acts, and passes the answer on", async () => {
    const view = page.locator("[data-testid=tab-view][data-focused]");
    const message = view.getByRole("textbox", { name: "Message" });
    await message.fill("ask me first");
    await message.press("Enter");
    const asks = view.getByRole("region", { name: "The agent asks" });
    await asks.getByText("Create a page").waitFor({ timeout: 10_000 });
    await asks.getByRole("button", { name: "Allow" }).click();
    await view.locator("[data-doc-content]").getByText("answer:yes").waitFor({ timeout: 10_000 });
  });
});
