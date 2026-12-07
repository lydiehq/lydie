// Text recognition in the built app: a picture added to a folder is read by Vision in the main
// process, and search finds its words. macOS 15 or later (the helper says whether it can).
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { Platform } from "@lydie/platform";
import { _electron as electron } from "playwright-core";
import type { ElectronApplication, Page } from "playwright-core";

import { canRecognize, helperPath } from "../src/main/text-recognition.ts";
import { launchEnv } from "./env.ts";
import { poll } from "./poll.ts";

const electronBinary = createRequire(import.meta.url)("electron") as string;
const mainDir = resolve(import.meta.dirname, "../out/main");
const helper = helperPath(mainDir);
const able = helper !== null && (await canRecognize(helper));

declare global {
  interface Window {
    lydiePlatform: Platform;
  }
}

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

describe.skipIf(!able)("text recognition", () => {
  let base: string;
  let app: ElectronApplication;
  let page: Page;
  let workspaceId: string;

  async function request<T>(method: string, input: unknown): Promise<T> {
    const result = (await page.evaluate(
      ([method, input]) =>
        window.lydiePlatform.services!.request("lydie-backend", method as never, input as never),
      [method, input] as const,
    )) as Result<T>;
    if (!result.ok) throw new Error(`${method}: ${result.error.message}`);
    return result.value;
  }
  const execute = <T>(id: string, input: unknown) => request<T>("execute", { id, input });

  beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "lydie-e2e-ocr-")));
    const folder = join(base, "vault");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "Recipes.md"), "Cards from the kitchen drawer.\n");
    app = await electron.launch({
      executablePath: electronBinary,
      args: [join(mainDir, "index.js"), "--diagnostics", `--open-folder=${folder}`],
      env: launchEnv({ LYDIE_USER_DATA: join(base, "user-data") }),
    });
    page = await app.firstWindow();
    await page.getByTestId("files").waitFor();
    const info = (await page.evaluate(() =>
      window.lydiePlatform.services!.request("lydie-backend", "info", null),
    )) as { workspaceId: string };
    workspaceId = info.workspaceId;
    await poll(
      () =>
        page.evaluate(() =>
          window.lydiePlatform.services!.request("lydie-vault", "status", null),
        ) as Promise<{ state: string }>,
      (status) => status.state === "ready",
    );
  });

  afterAll(async () => {
    await app?.close();
    if (base) await rm(base, { recursive: true, force: true });
  });

  it("finds words in a picture, and leaves the reading to the main process", async () => {
    const recipes = (
      await execute<{ entries: { id: string; title: string }[] }>("doc.listTree", { workspaceId })
    ).entries.find((entry) => entry.title === "Recipes")!;
    const card = await readFile(resolve(import.meta.dirname, "../test/fixtures/recipe-card.png"));
    const added = (await page.evaluate(
      ([workspaceId, documentId, base64]) =>
        window.lydiePlatform.services!.request("lydie-backend", "attachmentAdd", {
          input: {
            workspaceId,
            documentId,
            filename: "recipe-card.png",
            contentType: "image/png",
            data: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
          },
        }),
      [workspaceId, recipes.id, card.toString("base64")] as const,
    )) as Result<{ id: string }>;
    if (!added.ok) throw new Error(added.error.message);

    // Windows are not asked to read files here.
    expect(await request("attachmentTextPending", { limit: 10 })).toEqual([]);

    type Hit = { id: string; attachment?: { id: string; filename: string; page: number } };
    const hits = await poll(
      async () =>
        (await execute<{ hits: Hit[] }>("doc.search", { workspaceId, query: "cinnamon butter" }))
          .hits,
      (found) => found.length > 0,
      20_000,
    );
    expect(hits).toEqual([
      expect.objectContaining({
        id: recipes.id,
        attachment: { id: added.value.id, filename: "recipe-card.png", page: 1 },
      }),
    ]);
    const text = await execute<{ status: string; source: string; pages: { text: string }[] }>(
      "attachment.getText",
      { id: added.value.id },
    );
    expect(text).toMatchObject({ status: "ready", source: "ocr" });
    expect(text.pages[0]?.text).toContain("Plenty of butter");
  });
});
