// The web clipper's way into folders, end to end: the app registers its relay in a Chromium
// profile (LYDIE_CLIPPER_HOSTS), Chromium starts the relay for a test extension, and clips land in
// the folder's inbox. Then with the app closed: the relay offers the folders the app listed last,
// starts the app in the background when asked, the clip lands, and that app quits by itself once
// the browser lets go. The extension is a page with a `key` (a known id) and the permission; the
// clipper's own UI is tested against a scripted host in apps/clipper/e2e/native.e2e.ts.
//
// Needs the relay (`bun run build:native`) and Playwright's Chromium (`bunx playwright install
// chromium`); skipped without them. Windows registers through the registry, which this test
// does not use, so it runs on macOS and Linux.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { CLIPPER_EXTENSION_IDS } from "@lydie/contract";
import { _electron as electron, chromium } from "playwright-core";
import type { BrowserContext, ElectronApplication, Page } from "playwright-core";

import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainScript = resolve(import.meta.dirname, "../out/main/index.js");
const relay = resolve(
  import.meta.dirname,
  "../native/build/clipper-host",
  `${process.platform}-${process.arch}`,
  "lydie-clipper-host",
);
const HOST = "co.lydie.clipper";

function chromiumInstalled(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

function extensionKey() {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" });
  const hex = createHash("sha256").update(der).digest("hex").slice(0, 32);
  const id = hex.replace(/./g, (c) => String.fromCharCode(97 + Number.parseInt(c, 16)));
  return { key: der.toString("base64"), id };
}

type Frame = Record<string, unknown>;
// The part of the extension API the page uses (this package has no @types/chrome).
type Chrome = {
  runtime: {
    lastError?: { message?: string };
    connectNative(host: string): {
      postMessage(message: unknown): void;
      disconnect(): void;
      onMessage: { addListener(listener: (message: unknown) => void): void };
      onDisconnect: { addListener(listener: () => void): void };
    };
  };
};
declare global {
  interface Window {
    host: { send(message: unknown): void; frames: Frame[]; close(): void };
    chrome: Chrome;
  }
}

const runs =
  process.platform !== "win32" &&
  existsSync(mainScript) &&
  existsSync(relay) &&
  chromiumInstalled();

describe.skipIf(!runs)("saving to a folder from the browser", () => {
  let base: string;
  let folder: string;
  let profile: string;
  let env: Record<string, string>;
  let app: ElectronApplication | null = null;
  let browser: BrowserContext;
  let page: Page;
  let extensionId: string;

  // A fresh connection to the host, as the clipper's popup makes one.
  const connect = () =>
    page.evaluate((host) => {
      const { runtime } = window.chrome;
      const port = runtime.connectNative(host);
      const frames: Record<string, unknown>[] = [];
      port.onMessage.addListener((message) => frames.push(message as Record<string, unknown>));
      port.onDisconnect.addListener(() =>
        frames.push({ disconnected: runtime.lastError?.message ?? true }),
      );
      window.host = { send: (m) => port.postMessage(m), frames, close: () => port.disconnect() };
    }, HOST);
  const send = (message: unknown) => page.evaluate((m) => window.host.send(m), message);
  const frames = () => page.evaluate(() => window.host.frames);
  const frame = async (match: (f: Frame) => boolean, timeout = 15_000) => {
    const all = await poll(frames, (list) => list.some(match), timeout);
    const found = all.find(match);
    if (!found) throw new Error(`No such message in ${JSON.stringify(all)}`);
    return found;
  };
  const reply = (id: number) => frame((f) => f.id === id);

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-clipper-")));
    folder = join(base, "Notes");
    await mkdir(folder);
    await writeFile(join(folder, "Hello.md"), "hello\n");
    profile = join(base, "profile");
    await mkdir(join(profile, "NativeMessagingHosts"), { recursive: true });

    const extension = join(base, "extension");
    await mkdir(extension);
    const { key, id } = extensionKey();
    extensionId = id;
    await writeFile(
      join(extension, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Clipper test",
        version: "1",
        key,
        permissions: ["nativeMessaging"],
      }),
    );
    await writeFile(join(extension, "page.html"), "<!doctype html><title>test</title>");

    env = launchEnv({
      LYDIE_USER_DATA: join(base, "user-data"),
      LYDIE_CLIPPER: "1",
      LYDIE_CLIPPER_HOSTS: join(profile, "NativeMessagingHosts"),
      LYDIE_CLIPPER_EXTENSION_IDS: id,
      LYDIE_CLIPPER_IDLE_MS: "1500",
    });
    app = await electron.launch({
      executablePath: electronBinary,
      args: [mainScript, "--diagnostics", `--open-folder=${folder}`],
      env,
    });
    await app.firstWindow();
    // The app registers its relay shortly after start.
    const manifestPath = join(profile, "NativeMessagingHosts", `${HOST}.json`);
    await poll(async () => existsSync(manifestPath), Boolean, 15_000);

    browser = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    page = await browser.newPage();
    await page.goto(`chrome-extension://${id}/page.html`);
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    await rm(base, { recursive: true, force: true });
  });

  it("registers a manifest that names the relay copied into the profile and our extension", async () => {
    const manifest = JSON.parse(
      await readFile(join(profile, "NativeMessagingHosts", `${HOST}.json`), "utf8"),
    );
    expect(manifest).toEqual({
      name: HOST,
      description: "Lydie: saves web clips to folders on this computer",
      path: join(base, "user-data", "clipper", "lydie-clipper-host"),
      type: "stdio",
      allowed_origins: [...CLIPPER_EXTENSION_IDS.chrome, extensionId].map(
        (id) => `chrome-extension://${id}/`,
      ),
    });
  });

  it("lists the open folder and saves a clip into its inbox", async () => {
    await connect();
    await send({ id: 1, type: "hello", protocol: 1, client: "test" });
    expect(await reply(1)).toMatchObject({ ok: true, result: { app: "Lydie", protocol: 1 } });
    await send({ id: 2, type: "destinations" });
    const destinations = (await reply(2)) as {
      result: { folders: { id: string; name: string; open: boolean }[] };
    };
    const notes = destinations.result.folders.find((f) => f.name === "Notes");
    expect(notes?.open).toBe(true);

    await send({
      id: 3,
      type: "capture",
      folderId: notes!.id,
      capture: {
        title: "From the browser",
        markdown: "Clipped text.",
        url: "https://example.com/post",
        type: "article",
        properties: { Site: "Example" },
      },
    });
    expect(await reply(3)).toMatchObject({
      ok: true,
      result: { title: "From the browser", inbox: "Inbox", folder: { name: "Notes" } },
    });
    const file = join(folder, "Inbox", "From the browser.md");
    await poll(async () => existsSync(file), Boolean, 10_000);
    const text = await readFile(file, "utf8");
    expect(text).toContain("Link: https://example.com/post");
    expect(text).toContain("Type: article");
    expect(text).toContain("Site: Example");
    expect(text).toContain("Clipped text.");

    await send({ id: 4, type: "read-everything" });
    expect(await reply(4)).toMatchObject({ ok: false, error: { code: "unsupported" } });
    await page.evaluate(() => window.host.close());
  }, 60_000);

  it("with the app closed: offers the last folders, starts the app, saves, and the app quits", async () => {
    await app!.close();
    app = null;

    await connect();
    const first = await frame((f) => f.type === "relay");
    expect(first).toMatchObject({ state: "not-running" });
    const cached = (first.cached as { folders: { id: string; name: string; open: boolean }[] })
      .folders;
    const notes = cached.find((f) => f.name === "Notes")!;
    expect(notes.open).toBe(false);

    await send({ type: "launch" });
    await frame((f) => f.state === "starting");
    await send({ id: 1, type: "hello", protocol: 1 });
    expect(await reply(1)).toMatchObject({ ok: true });
    await send({
      id: 2,
      type: "capture",
      folderId: notes.id,
      capture: { title: "While closed", markdown: "Saved with Lydie closed." },
    });
    expect(await reply(2)).toMatchObject({ ok: true, result: { folder: { name: "Notes" } } });
    const file = join(folder, "Inbox", "While closed.md");
    await poll(async () => existsSync(file), Boolean, 10_000);
    expect(await readFile(file, "utf8")).toContain("Saved with Lydie closed.");

    // Let go: the app started for the clip quits (LYDIE_CLIPPER_IDLE_MS), and says so again.
    await page.evaluate(() => window.host.close());
    const gone = await poll(
      async () => {
        // Each look is a connection, which keeps the app: leave it more than its idle time.
        await Bun.sleep(2500);
        await connect();
        await send({ id: 9, type: "hello", protocol: 1 });
        const reached = await frame((f) => f.type === "relay" || f.id === 9, 5000).catch(
          () => null,
        );
        await page.evaluate(() => window.host.close());
        return reached;
      },
      (reached) => reached?.type === "relay",
      30_000,
    );
    expect(gone).toMatchObject({ type: "relay", state: "not-running" });
  }, 90_000);
});
