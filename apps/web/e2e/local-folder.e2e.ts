// This browser's workspace is a folder of Markdown in OPFS: notes are files there and survive a
// reload, a workspace from before folders moves into one, and one tab at a time writes it.
// Run: `bun run test:e2e` (builds first).
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";

import type { BrowserContext, Page } from "playwright";

import {
  activeEditor,
  createDoc,
  newProfile,
  openApp,
  startServer,
  treeItem,
  until,
  watchErrors,
} from "./helpers.ts";
import type { Server } from "./helpers.ts";

let server: Server;
let context: BrowserContext;
let errors: string[];

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(async () => {
  context = await newProfile();
  errors = [];
});

afterEach(async () => {
  await context?.close();
  expect(errors).toEqual([]);
});

// Every file of this browser's workspace folder (path → text), read from OPFS.
function folderFiles(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const record = JSON.parse(localStorage.getItem("lydie:local-workspace") ?? "null") as {
      id: string;
    } | null;
    if (!record) return {};
    const root = await navigator.storage.getDirectory();
    const workspaces = await root.getDirectoryHandle("workspaces");
    type Dir = FileSystemDirectoryHandle & {
      entries(): AsyncIterable<[string, FileSystemHandle]>;
    };
    const walk = async (dir: Dir, prefix: string, out: Record<string, string>) => {
      for await (const [name, handle] of dir.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === "directory") await walk(handle as Dir, path, out);
        else out[path] = await (await (handle as FileSystemFileHandle).getFile()).text();
      }
    };
    // The app replaces files while it saves, so one just listed can be gone, or replaced, when it is
    // read.
    for (let attempt = 1; ; attempt++) {
      try {
        const out: Record<string, string> = {};
        await walk((await workspaces.getDirectoryHandle(record.id)) as Dir, "", out);
        return out;
      } catch (error) {
        const { name } = error as DOMException;
        if (attempt >= 20 || !["NotFoundError", "NotReadableError"].includes(name)) throw error;
      }
    }
  });
}

async function open(url = server.url): Promise<Page> {
  const page = await openApp(context, url);
  errors.push(...watchErrors(page));
  return page;
}

test("notes are Markdown files in the folder and survive a reload", async () => {
  const page = await open();
  await createDoc(page, "Folder note", "Kept as a file.");
  await until(
    async () => (await folderFiles(page))["Folder note.md"]?.includes("Kept as a file.") ?? false,
    10_000,
    "the note's file",
  );
  const files = await folderFiles(page);
  expect(JSON.parse(files[".lydie/workspace.json"]!).workspaceId).toBeString();
  // The Getting started page is files too.
  expect(Object.keys(files).some((p) => p.startsWith("Getting started"))).toBe(true);

  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await treeItem(page, "Folder note").click();
  await activeEditor(page).filter({ hasText: "Kept as a file." }).waitFor({ timeout: 10_000 });
});

test("a table column dragged wider keeps its width in the file and after a reload", async () => {
  const page = await open();
  await createDoc(page, "Table widths", "Team");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/table", { delay: 10 });
  await page.keyboard.press("Enter");
  await page.keyboard.type("Name", { delay: 10 });
  const header = () => activeEditor(page).locator("th").first();
  const before = (await header().boundingBox())!;
  await page.mouse.move(before.x + before.width - 1, before.y + before.height / 2);
  const bar = page.locator(".lydie-table-resize:not([hidden])");
  await bar.waitFor();
  const grip = (await bar.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 40, grip.y + grip.height / 2, { steps: 4 });
  await page.mouse.move(grip.x + grip.width / 2 + 80, grip.y + grip.height / 2, { steps: 4 });
  await page.mouse.up();
  const wanted = Math.round(before.width) + 80;
  await until(
    async () =>
      (await folderFiles(page))["Table widths.md"]?.includes(`:::table{widths="${wanted} `) ??
      false,
    10_000,
    "the widths in the file",
  );
  expect((await folderFiles(page))["Table widths.md"]).toContain("| Name |");

  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await treeItem(page, "Table widths").click();
  await activeEditor(page).filter({ hasText: "Name" }).waitFor({ timeout: 10_000 });
  expect(Math.round((await header().boundingBox())!.width)).toBe(wanted);
});

test("a workspace from before folders moves into one, keeping everything", async () => {
  const page = await context.newPage();
  errors.push(...watchErrors(page));
  await page.goto(`${server.url}?legacy`);
  await page.getByTestId("app-shell").waitFor({ timeout: 60_000 });
  await treeItem(page, "Legacy note").waitFor({ timeout: 10_000 });

  const files = await folderFiles(page);
  expect(files["Legacy note.md"]).toContain("Written before folders, then edited.");
  expect(files["Legacy note/Legacy child.md"]).toContain("A child.");
  expect(files[".trash/Legacy trash.md"]).toContain("bin");
  expect(files["attachments/legacy.txt"]).toBe("LEGACY BYTES");
  const record = await page.evaluate(() => localStorage.getItem("lydie:local-workspace"));
  expect(JSON.parse(record!).folder).toBe(true);

  // The next start lets the old database go; the notes stay.
  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await treeItem(page, "Legacy note").click();
  await activeEditor(page).filter({ hasText: "then edited" }).waitFor({ timeout: 10_000 });
  await until(
    async () =>
      page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const powersync = await root.getDirectoryHandle("powersync").catch(() => null);
        if (!powersync) return true;
        return powersync
          .getDirectoryHandle("lydie-local.db")
          .then(() => false)
          .catch(() => true);
      }),
    15_000,
    "the old database deleted",
  );
  const after = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("lydie:local-workspace")!),
  );
  expect(after.db).toBeUndefined();
});

test("one tab at a time: the next one takes over once the first has written its notes", async () => {
  const first = await open();
  const second = await context.newPage();
  errors.push(...watchErrors(second));
  await second.goto(server.url);
  await second.getByText("Lydie is open in another tab").waitFor({ timeout: 30_000 });

  await createDoc(first, "Before the handover", "Typed in the first tab.");
  await second.getByRole("button", { name: "Use Lydie here" }).click();
  await first.getByText("Lydie was opened in another tab").waitFor({ timeout: 30_000 });
  await second.getByTestId("app-shell").waitFor({ timeout: 30_000 });
  await treeItem(second, "Before the handover").click();
  await activeEditor(second)
    .filter({ hasText: "Typed in the first tab." })
    .waitFor({ timeout: 10_000 });
});
