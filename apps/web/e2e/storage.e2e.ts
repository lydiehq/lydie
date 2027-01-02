// What the browser keeps when things go wrong: a database an older version left, a browser killed
// while it writes, two tabs, a full disk, a folder that takes no writes.
// Run: `bun run test:e2e` (builds first).
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserContext, Page } from "playwright";

import {
  activeEditor,
  browserType,
  createDoc,
  openApp,
  startServer,
  treeItem,
  until,
  untilSaved,
} from "./helpers.ts";
import type { Server } from "./helpers.ts";

let server: Server;
const contexts = new Set<BrowserContext>();
const dirs: string[] = [];

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server?.stop();
});

afterEach(async () => {
  for (const context of contexts) await context.close().catch(() => {});
  contexts.clear();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

function profile(): string {
  const dir = mkdtempSync(join(tmpdir(), "lydie-storage-"));
  dirs.push(dir);
  return dir;
}

async function launch(dir: string): Promise<BrowserContext> {
  const context = await browserType().launchPersistentContext(dir, {
    viewport: { width: 1200, height: 800 },
  });
  contexts.add(context);
  return context;
}

type Files = Record<string, string>;

// The workspace folder's files (path → text).
const folderFiles = (page: Page): Promise<Files> =>
  page.evaluate(async () => {
    const { id } = JSON.parse(localStorage.getItem("lydie:local-workspace")!) as { id: string };
    const root = await navigator.storage.getDirectory();
    type Dir = FileSystemDirectoryHandle & {
      entries(): AsyncIterable<[string, FileSystemHandle]>;
    };
    const walk = async (dir: Dir, prefix: string, out: Record<string, string>) => {
      for await (const [name, handle] of dir.entries()) {
        const path = `${prefix}${name}`;
        if (handle.kind === "directory") await walk(handle as Dir, `${path}/`, out);
        else out[path] = await (await (handle as FileSystemFileHandle).getFile()).text();
      }
      return out;
    };
    const all = await root.getDirectoryHandle("workspaces");
    // A file just listed can be replaced before it is read.
    for (let attempt = 1; ; attempt++) {
      try {
        return await walk((await all.getDirectoryHandle(id)) as Dir, "", {});
      } catch (error) {
        if (attempt >= 20) throw error;
      }
    }
  });

const body = (i: number) => `Start ${i}. ${"Lorem ipsum dolor sit amet. ".repeat(2000)}End ${i}.`;

// Writes pages one after another until the page goes away; `done` hears of each once it is saved.
async function writeForever(page: Page, done: (i: number) => void): Promise<void> {
  await page.exposeFunction("saved", done);
  void page
    .evaluate(async (filler) => {
      const { host } = (window as any).__lydie;
      const { workspaceId } = host.app.workspace;
      for (let i = 0; ; i++) {
        await host.backend.execute("doc.create", {
          workspaceId,
          title: `Stress ${i}`,
          markdown: `Start ${i}. ${filler}End ${i}.`,
        });
        await (window as any).saved(i);
      }
    }, "Lorem ipsum dolor sit amet. ".repeat(2000))
    .catch(() => {});
}

// Every page said to be saved is whole, in the app and in the folder, and no file is half written.
// The app shows before it has compared the two, which finishes what the last one began.
async function expectWhole(page: Page, saved: readonly number[]): Promise<void> {
  let wrong = await notWhole(page, saved);
  for (const end = Date.now() + 15_000; wrong.length > 0 && Date.now() < end;) {
    await Bun.sleep(100);
    wrong = await notWhole(page, saved);
  }
  expect(wrong).toEqual([]);
}

async function notWhole(page: Page, saved: readonly number[]): Promise<string[]> {
  const pages: Files = await page.evaluate(async () => {
    const { host } = (window as any).__lydie;
    const { workspaceId } = host.app.workspace;
    const out: Record<string, string> = {};
    for (const { id, title } of await host.backend.query("doc.tree", { workspaceId })) {
      const [doc] = await host.backend.query("doc.get", { id, includeBody: true });
      out[title] = doc?.body?.markdown ?? "";
    }
    return out;
  });
  const files = await folderFiles(page);
  const wrong: string[] = [];
  for (const i of saved) {
    if (pages[`Stress ${i}`]?.trim() !== body(i)) wrong.push(`page ${i}`);
    if (!files[`Stress ${i}.md`]?.trim().endsWith(body(i))) wrong.push(`file ${i}`);
  }
  for (const [path, text] of Object.entries(files)) {
    const i = /^Stress (\d+)\.md$/.exec(path)?.[1];
    if (i && !text.trim().endsWith(body(Number(i)))) wrong.push(`half of ${path}`);
  }
  return wrong;
}

test("a browser killed while it writes opens again with every page it had saved", async () => {
  const dir = profile();
  let context = await launch(dir);
  const page = await openApp(context, server.url);
  const saved: number[] = [];
  await writeForever(page, (i) => void saved.push(i));
  await until(() => saved.length >= 5, 30_000, "some pages saved");
  // No chance to finish a transaction or to close a file.
  try {
    execFileSync("pkill", ["-9", "-f", "--", `--user-data-dir=${dir}`]);
  } catch {
    // One of its processes may be gone before pkill comes to it.
  }
  await context.close().catch(() => {});
  contexts.delete(context);

  context = await launch(dir);
  await expectWhole(await openApp(context, server.url), saved);
});

test("a tab that crashes while it writes opens again with every page it had saved", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  const saved: number[] = [];
  await writeForever(page, (i) => void saved.push(i));
  await until(() => saved.length >= 5, 30_000, "some pages saved");
  const crashed = page.waitForEvent("crash");
  await page.goto("chrome://crash").catch(() => {});
  await crashed;
  await expectWhole(await openApp(context, server.url), saved);
});

test("a new page whose file still waits when the tab crashes is there, and gets its file", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  // The folder never answers: everything after this waits behind it, as behind a long rename.
  await page.evaluate(() => {
    (FileSystemFileHandle.prototype as any).createWritable = () => new Promise(() => {});
  });
  await page.evaluate(() => {
    const { host } = (window as any).__lydie;
    const { workspaceId } = host.app.workspace;
    for (const title of ["Stuck", "Behind it"])
      void host.backend.execute("doc.create", { workspaceId, title, markdown: `In ${title}.` });
  });
  await treeItem(page, "Behind it").waitFor();
  await untilSaved(page, "Behind it", "In Behind it.");
  const crashed = page.waitForEvent("crash");
  await page.goto("chrome://crash").catch(() => {});
  await crashed;

  const again = await openApp(context, server.url);
  await until(
    async () => {
      const files = await folderFiles(again);
      return ["Stuck", "Behind it"].every((t) => files[`${t}.md`]?.includes(`In ${t}.`) ?? false);
    },
    15_000,
    "both pages' files",
  );
  for (const title of ["Stuck", "Behind it"]) await treeItem(again, title).waitFor();
});

test("a tab that takes over from one that is writing has every page that one saved", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  const saved: number[] = [];
  await writeForever(page, (i) => void saved.push(i));
  await until(() => saved.length >= 5, 30_000, "some pages saved");
  const second = await context.newPage();
  await second.goto(server.url);
  await second.getByRole("button", { name: "Use Lydie here" }).click();
  await second.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await expectWhole(second, [...saved]);
});

test("a workspace whose record did not reach the disk is found by its folder", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  await createDoc(page, "First note", "Written at once.");
  await untilSaved(page, "First note", "Written at once.");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await treeItem(page, "First note").click();
  await activeEditor(page).getByText("Written at once.").waitFor();
});

const FULL = "This device is out of storage space.";

test("a full disk says so, on the page too, and the page is saved once there is room", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  await createDoc(page, "Long page", "Before.");
  await until(
    async () => (await folderFiles(page))["Long page.md"]?.includes("Before.") ?? false,
    10_000,
    "the page's file",
  );
  const devtools = await context.newCDPSession(page);
  const { origin } = new URL(server.url);
  const { usage } = await devtools.send("Storage.getUsageAndQuota", { origin });
  await devtools.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: usage + 200_000 });
  await activeEditor(page).click();
  await page.evaluate(
    (text) => {
      document.execCommand("insertText", false, text);
    },
    `Too much. ${"word ".repeat(200_000)}`,
  );
  await page.getByText(FULL).first().waitFor({ timeout: 20_000 });

  await devtools.send("Storage.overrideQuotaForOrigin", { origin });
  await activeEditor(page).press("End");
  await page.keyboard.type(" Room again.");
  await until(
    async () => (await folderFiles(page))["Long page.md"]?.includes("Room again.") ?? false,
    30_000,
    "the page's file, once there is room",
  );
});

test("a folder that takes no writes says so on the page, and gets it when it does again", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  await createDoc(page, "Kept here", "Before.");
  await until(
    async () => (await folderFiles(page))["Kept here.md"]?.includes("Before.") ?? false,
    10_000,
    "the page's file",
  );
  await page.evaluate(() => {
    const handle = FileSystemFileHandle.prototype as any;
    handle.taken = handle.createWritable;
    handle.createWritable = () =>
      Promise.reject(new DOMException("Held", "NoModificationAllowedError"));
  });
  await activeEditor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" And after.");
  const banner = page.getByTestId("unsaved-banner");
  await banner.waitFor({ timeout: 15_000 });
  expect(await banner.innerText()).toContain("This page is not saved to the folder yet.");
  await page.getByText("Could not save", { exact: true }).waitFor();
  expect((await folderFiles(page))["Kept here.md"]).not.toContain("And after.");

  // A restart meanwhile loses nothing.
  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await treeItem(page, "Kept here").click();
  await activeEditor(page).getByText("Before. And after.").waitFor({ timeout: 10_000 });
  await until(
    async () => (await folderFiles(page))["Kept here.md"]?.includes("And after.") ?? false,
    15_000,
    "the page's file, once the folder takes it",
  );
  await banner.waitFor({ state: "detached" });
});

const versionMark = (page: Page) =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("lydie:schema-version:"));
    return Number(localStorage.getItem(key!));
  });

test("a database the first release left is brought up to date; a newer one is not touched", async () => {
  const context = await launch(profile());
  const page = await openApp(context, server.url);
  await createDoc(page, "From before", "Written by an older version.");
  await untilSaved(page, "From before", "Written by an older version.");
  // Only the database has comments: a folder indexed anew would come without.
  const comments = (add?: string): Promise<string[]> =>
    page.evaluate(async (text) => {
      const { host } = (window as any).__lydie;
      const { workspaceId } = host.app.workspace;
      const pages = await host.backend.query("doc.tree", { workspaceId });
      const documentId = pages.find((p: { title: string }) => p.title === "From before").id;
      if (text) await host.backend.execute("thread.create", { documentId, body: text });
      const { threads } = await host.backend.execute("thread.list", { documentId });
      return threads.map((t: { body: string }) => t.body);
    }, add);
  await comments("An old comment");
  const latest = await versionMark(page);
  expect(latest).toBeGreaterThan(10);

  // Twice: the second finds what the first upgrade made.
  for (let i = 0; i < 2; i++) {
    await page.goto(new URL("/?older=10", server.url).toString());
    await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
    await treeItem(page, "From before").click();
    await activeEditor(page).getByText("Written by an older version.").waitFor();
    expect(await comments()).toEqual(["An old comment"]);
    expect(await versionMark(page)).toBe(latest);
  }

  await page.goto(new URL("/?older=999", server.url).toString());
  await page.getByText(/newer version of Lydie/).waitFor({ timeout: 30_000 });
  expect(await versionMark(page)).toBe(999);
});
