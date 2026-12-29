import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { queries } from "@lydie/store";
import { createDirectoryBlob, openNodeStore } from "@lydie/store/node";

import { assembleCore } from "./core-host.ts";
import { createLocalImages } from "./local-images.ts";
import type { ImageFiles } from "./local-images.ts";
import { openLocalWorkspace } from "./local-workspace.ts";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const bytes = (text: string) => new TextEncoder().encode(text);

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "lydie-images-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const blob = createDirectoryBlob(join(dir, "attachments"));
  const files: ImageFiles = {
    ...blob,
    has: (key) => blob.has!(key),
    urlOf: (key) => pathToFileURL(join(dir, "attachments", key.slice(0, 2), key)).href,
  };
  // As core.ts puts it together.
  const workspace = await openLocalWorkspace(store, files);
  const core = await assembleCore(workspace, null, createLocalImages(workspace, files));
  cleanups.push(() => core.close());
  const { runtime, workspaceId } = core;
  const images = core.images!;
  const page = async (title: string) =>
    (await runtime.execute("doc.create", { workspaceId, title })).id;
  // What the image shows, or null.
  const shown = async (documentId: string, src: string) => {
    const answer = await images.resolve({ documentId, src });
    return answer.kind === "url" ? Bun.file(new URL(answer.url)).text() : null;
  };
  const rows = () => store.query(queries.attachments(workspaceId, { includeDeleted: true }));
  return { ...workspace, images, page, shown, rows, blob };
}

test("photos of one name each keep their own, also beside one in the trash", async () => {
  const { images, page, shown, rows, runtime } = await setup();
  const id = await page("Trip");
  const add = (text: string) =>
    images.add({ documentId: id, name: "image.png", data: bytes(text) });
  expect(await add("trashed")).toBe("![[image.png]]");
  await runtime.execute("attachment.delete", { id: (await rows())[0]!.id });
  expect(await shown(id, "image.png")).toBeNull();

  expect(await Promise.all([add("one"), add("two")])).toEqual([
    "![[image 2.png]]",
    "![[image 3.png]]",
  ]);
  expect(await shown(id, "image 2.png")).toBe("one");
  expect(await shown(id, "Image 3.png|right|300")).toBe("two");
});

test("an image is found by name on its own page first, by path, by encoded name and by id", async () => {
  const { page, shown, runtime, workspaceId, blob, rows } = await setup();
  const [mine, other] = [await page("Mine"), await page("Other")];
  for (const [documentId, text, key] of [
    [mine, "mine", "a".repeat(64)],
    [other, "other", "b".repeat(64)],
  ] as const) {
    await blob.put(key, bytes(text));
    await runtime.execute("attachment.create", {
      workspaceId,
      documentId,
      filename: "My photo.png",
      contentType: "image/png",
      size: text.length,
      sha256: key,
    });
  }
  expect(await shown(mine, "My photo.png")).toBe("mine");
  expect(await shown(other, "../files/My%20photo.png")).toBe("other");
  const theirs = (await rows()).find((row) => row.documentId === other)!;
  expect(await shown(mine, `attachment:${theirs.id}`)).toBe("other");
  await blob.delete("b".repeat(64));
  expect(await shown(mine, `attachment:${theirs.id}`)).toBeNull();
});

test("an image added or deleted after its name was looked for is found as it is now", async () => {
  const { images, page, shown, rows, runtime } = await setup();
  const id = await page("Trip");
  expect(await shown(id, "image.png")).toBeNull();
  await images.add({ documentId: id, name: "image.png", data: bytes("one") });
  expect(await shown(id, "image.png")).toBe("one");
  await runtime.execute("attachment.delete", { id: (await rows())[0]!.id });
  const deadline = Date.now() + 5_000;
  while ((await shown(id, "image.png")) !== null) {
    if (Date.now() > deadline) throw new Error("A deleted image is still found");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
});

test("a picture just added to a page is shown instead of another page's of that name", async () => {
  const { page, shown, runtime, workspaceId, blob } = await setup();
  const [mine, other] = [await page("Mine"), await page("Other")];
  const add = async (documentId: string, text: string, key: string) => {
    await blob.put(key, bytes(text));
    const file = { filename: "image.png", contentType: "image/png", size: text.length };
    await runtime.execute("attachment.create", { workspaceId, documentId, ...file, sha256: key });
  };
  await add(other, "other", "b".repeat(64));
  expect(await shown(mine, "image.png")).toBe("other");
  await add(mine, "mine", "a".repeat(64));
  expect(await shown(mine, "image.png")).toBe("mine");
});

test("a page cannot show a file of the phone", async () => {
  const { images, page } = await setup();
  const documentId = await page("Note");
  for (const src of ["file:///etc/hosts", "/etc/hosts", "../lydie-local.db"])
    expect(await images.resolve({ documentId, src })).toEqual({ kind: "missing" });
});

test("a photo is stored as what its bytes are, and one other devices cannot show is refused", async () => {
  const { images, page, rows } = await setup();
  const documentId = await page("Trip");
  const photo = { documentId, name: "IMG_1.HEIC", data: bytes("photo") };
  await expect(images.add(photo)).rejects.toMatchObject({ code: "invalid_input" });
  expect(await rows()).toEqual([]);
  expect(await images.add({ ...photo, contentType: "image/jpeg" })).toBe("![[IMG_1.jpg]]");
});
