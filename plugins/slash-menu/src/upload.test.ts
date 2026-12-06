import { describe, expect, test } from "bun:test";

import type { Attachment } from "@lydie/plugin-api";

import { storeFiles } from "./upload.ts";

let workspaces = 0;

// A workspace with these attachments. The list is read as it was when asked, as a query result is.
function fakeApp(existing: Partial<Attachment>[] = [], options: { failOn?: string } = {}) {
  const workspaceId = `ws-${++workspaces}`;
  const rows = existing.map((a) => ({ deletedAt: null, ...a }) as Attachment);
  const app = {
    workspace: { workspaceId, mode: "local" },
    historyScope: () => "test",
    backend: {
      query: async () => [...rows],
      attachments: {
        add: async (input: { filename: string }) => {
          if (input.filename === options.failOn) throw new Error("disk full");
          const row = { ...input, id: crypto.randomUUID(), deletedAt: null } as Attachment;
          rows.unshift(row);
          return row;
        },
      },
    },
  };
  return { app: app as unknown as Parameters<typeof storeFiles>[0] };
}

const png = (name: string, bytes = [1]) =>
  new File([new Uint8Array(bytes)], name, { type: "image/png" });

describe("storeFiles", () => {
  test("a second image.png gets a name of its own", async () => {
    const { app } = fakeApp();
    const first = await storeFiles(app, [png("image.png", [1])], null);
    const second = await storeFiles(app, [png("image.png", [2])], null);
    expect(first.filenames).toEqual(["image.png"]);
    expect(second.filenames).toEqual(["image 2.png"]);
  });

  test("names in one batch, ignoring case, and of trashed attachments are taken", async () => {
    const { app } = fakeApp([{ filename: "Image.PNG", deletedAt: "2026-01-01T00:00:00.000Z" }]);
    const { filenames } = await storeFiles(app, [png("image.png"), png("image.png")], null);
    expect(filenames).toEqual(["image 2.png", "image 3.png"]);
  });

  test("pastes in quick succession do not take the same name", async () => {
    const { app } = fakeApp();
    const results = await Promise.all([
      storeFiles(app, [png("image.png", [1])], null),
      storeFiles(app, [png("image.png", [2])], null),
      storeFiles(app, [png("image.png", [3])], null),
    ]);
    expect(results.flatMap((r) => r.filenames).sort()).toEqual([
      "image 2.png",
      "image 3.png",
      "image.png",
    ]);
  });

  test("a name whose file was not stored can be given again", async () => {
    const options: { failOn?: string } = { failOn: "image.png" };
    const { app } = fakeApp([], options);
    await expect(storeFiles(app, [png("image.png")], null)).rejects.toThrow("disk full");
    delete options.failOn;
    expect((await storeFiles(app, [png("image.png")], null)).filenames).toEqual(["image.png"]);
  });

  test("characters that would end an embed's target are replaced", async () => {
    const { app } = fakeApp();
    expect((await storeFiles(app, [png("a]]b|c.png")], null)).filenames).toEqual(["a--b-c.png"]);
  });
});
