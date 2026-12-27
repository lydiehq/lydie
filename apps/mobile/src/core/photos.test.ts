import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { queries } from "@lydie/store";
import { createDirectoryBlob, openNodeStore } from "@lydie/store/node";
import { ApiError, createAttachmentSync } from "@lydie/sync";
import type { ApiClient } from "@lydie/sync";

import { createHostedPhotos, uploadLine } from "./hosted-photos";
import type { AccountFiles } from "./hosted-photos";
import { openLocalWorkspace } from "./local-workspace";
import { addPhotos, photoName } from "./photos";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const bytes = (text: string) => new TextEncoder().encode(text);

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "lydie-photos-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "account.sqlite"), mode: "synced" });
  cleanups.push(() => store.close());
  const blob = createDirectoryBlob(join(dir, "files"));
  const files: AccountFiles = {
    ...blob,
    has: (key) => blob.has!(key),
    list: () => blob.list!(),
    urlOf: (key) => `file:///${key}`,
  };
  const workspace = await openLocalWorkspace(store, files);
  const { runtime, workspaceId } = workspace;
  const { id: documentId } = await runtime.execute("doc.create", { workspaceId, title: "Trip" });
  const start = () => {
    const photos = createHostedPhotos(workspace, files);
    cleanups.push(() => photos.close());
    return photos;
  };
  const kept = async () => (await files.list()).length;
  const rows = () => store.query(queries.attachments(workspaceId, { includeDeleted: true }));
  return { store, files, documentId, start, kept, rows };
}

const read = async ({ uri }: { uri: string }) => {
  if (uri === "broken") throw new Error("Not an image");
  return { name: "IMG_1.HEIC", contentType: "image/jpeg", data: bytes(uri) };
};

const remote = async () => ({ kind: "later" }) as const;

function server(answer: () => unknown) {
  const api = { post: async () => answer(), get: async () => ({}) } as unknown as ApiClient;
  const sent: string[] = [];
  const put = async (_target: unknown, data: Uint8Array) => {
    sent.push(new TextDecoder().decode(data));
  };
  return { api, put, sent };
}

test("photos chosen together go into the page in one step, without the one that cannot be read", async () => {
  const { documentId, start } = await setup();
  const inserted: string[][] = [];
  const result = await addPhotos({
    picked: [{ uri: "one" }, { uri: "broken" }, { uri: "two" }],
    documentId,
    store: start(),
    read,
    insert: async (names) => inserted.push(names) > 0,
  });
  expect(inserted).toEqual([["IMG_1.jpg", "IMG_1 2.jpg"]]);
  expect(result).toMatchObject({ added: 2, failed: 1, lost: false });
  expect(String(result.error)).toBe("Error: Not an image");
});

test("photos whose page closed meanwhile leave no attachment and nothing to upload", async () => {
  const { documentId, start, rows, store } = await setup();
  const result = await addPhotos({
    picked: [{ uri: "one" }],
    documentId,
    store: start(),
    read,
    insert: async () => false,
  });
  expect(result).toMatchObject({ added: 0, lost: true });
  expect(await rows()).toEqual([]);
  expect(await store.uploads.list()).toEqual([]);
});

test("a hosted photo shows from this phone until it was sent, also after a restart, and then goes from it", async () => {
  const { documentId, start, kept, store, files } = await setup();
  const { filename } = await start().add({ documentId, ...(await read({ uri: "one" })) });
  const shown = (photos: ReturnType<typeof start>) =>
    photos.resolve({ documentId, src: filename }, remote);

  const again = start();
  expect(await shown(again)).toMatchObject({ kind: "url" });
  // Adding waits for the clearing at the start, which must leave what is unsent.
  await again.add({ documentId, ...(await read({ uri: "two" })) });
  expect(await kept()).toBe(2);

  const { api, put, sent } = server(() => ({ upload: { method: "PUT", url: "", headers: {} } }));
  await createAttachmentSync({ api, store, blob: files, put }).run();
  expect(sent.toSorted()).toEqual(["one", "two"]);

  const later = start();
  await later.add({ documentId, ...(await read({ uri: "three" })) });
  expect(await kept()).toBe(1);
  expect(await shown(later)).toEqual({ kind: "later" });
});

test("a file the server refuses is told once and stays on this phone", async () => {
  const { documentId, start, kept, store, files } = await setup();
  const photos = start();
  const refused: string[] = [];
  const told = new Promise<void>((resolve) =>
    photos.onRefused!((name) => {
      refused.push(name);
      resolve();
    }),
  );
  await photos.add({ documentId, ...(await read({ uri: "one" })) });
  const { api, put } = server(() => {
    throw new ApiError("client", "Too large", 413);
  });
  await createAttachmentSync({ api, store, blob: files, put }).run();
  await told;

  const next = start();
  next.onRefused!((name) => refused.push(name));
  await next.add({ documentId, ...(await read({ uri: "two" })) });
  expect(refused).toEqual(["IMG_1.jpg"]);
  expect(await kept()).toBe(2);
});

test("the upload line says how far it is, and that files wait while offline", () => {
  const uploading = { a: { loaded: 30, total: 100 }, b: { loaded: 0, total: 50 } };
  expect(uploadLine({ state: "syncing", uploading, pendingUploads: 2 })).toBe(
    "Uploading 2 files, 20%",
  );
  expect(uploadLine({ state: "offline", uploading: {}, pendingUploads: 1 })).toBe(
    "1 file kept on this phone until it can be sent",
  );
  expect(uploadLine({ state: "synced", uploading: {}, pendingUploads: 0 })).toBeNull();
});

test("a photo without a name is called by its day", () => {
  const day = new Date(2026, 11, 5);
  expect(photoName({ uri: "x" }, "camera", day)).toBe("Photo 2026-12-05");
  expect(photoName({ uri: "x" }, "scan", day)).toBe("Scan 2026-12-05");
  expect(photoName({ uri: "x", name: "IMG_7.PNG" }, "library", day)).toBe("IMG_7.PNG");
});
