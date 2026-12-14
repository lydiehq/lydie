import { afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";

import type { AttachmentTextLine } from "@lydie/contract";
import { addAttachment, attachmentTextSource, indexAttachmentTexts } from "@lydie/runtime";
import type { TextRecognizer } from "@lydie/runtime";

import { rebuildDerived } from "./derived.ts";
import { createDirectoryBlob } from "./node.ts";
import { queries } from "./queries.ts";
import { closeTestStores, nextLive, openTestStore } from "./test-utils.ts";

const WS = "ws1";
const bytes = (text: string) => new TextEncoder().encode(text);

// "Files" whose bytes are their pages, separated by form feeds.
const fake: TextRecognizer = {
  engine: "fake",
  engineVersion: "1",
  accepts: (file) => file.contentType === "application/pdf",
  async recognize(data) {
    return {
      source: "text-layer",
      pages: new TextDecoder()
        .decode(data)
        .split("\f")
        .map((text, i) => ({ page: i + 1, text })),
    };
  },
};

async function setup() {
  const { store, runtime, dir } = await openTestStore();
  const blob = createDirectoryBlob(join(dir, "blobs"));
  const source = attachmentTextSource({ db: store.ports.db, blob }, WS);
  const add = (filename: string, data: string, documentId?: string) =>
    addAttachment(runtime, blob, {
      workspaceId: WS,
      filename,
      contentType: "application/pdf",
      data: bytes(data),
      ...(documentId ? { documentId } : {}),
    });
  return { store, runtime, source, add };
}

afterEach(closeTestStores);

describe("attachment text", () => {
  it("finds a word inside a file, on the page that has it", async () => {
    const { store, runtime, source, add } = await setup();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "Recipes" });
    await runtime.ops.doc.create({ workspaceId: WS, title: "Cinnamon buns" });
    const pdf = await add("cards.pdf", "Flour and sugar\fCinnamon rolls, with crème", doc.id);
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 1, failed: 0, skipped: 0 });

    const hits = await store.search(WS, "cinnamon", { files: true });
    expect(hits.map((h) => [h.title, h.attachment ?? null])).toEqual([
      ["Cinnamon buns", null],
      ["Recipes", { id: pdf.id, filename: "cards.pdf", page: 2 }],
    ]);
    expect(hits[1]?.snippet).toBe("<mark>Cinnamon</mark> rolls, with crème");
    // Prefixes and folded diacritics, as in bodies.
    expect((await store.search(WS, "creme rol", { files: true }))[0]?.attachment?.page).toBe(2);
    // Every word has to be on the same page.
    expect(
      (await store.search(WS, "flour cinnamon", { files: true })).filter((h) => h.attachment),
    ).toEqual([]);
  });

  it("leaves files out unless asked", async () => {
    const { store, runtime, source, add } = await setup();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "A" });
    await add("a.pdf", "walrus", doc.id);
    await indexAttachmentTexts(source, fake);
    expect(await store.search(WS, "walrus")).toEqual([]);
    expect((await runtime.ops.doc.search({ workspaceId: WS, query: "walrus" })).hits).toHaveLength(
      1,
    );
    expect(
      (await runtime.ops.doc.search({ workspaceId: WS, query: "walrus", files: false })).hits,
    ).toEqual([]);
  });

  it("gives one hit per file, and one per file that shares the bytes", async () => {
    const { store, runtime, source, add } = await setup();
    const a = await runtime.ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await runtime.ops.doc.create({ workspaceId: WS, title: "B" });
    await add("one.pdf", "walrus\fwalrus walrus\fwalrus", a.id);
    await add("copy.pdf", "walrus\fwalrus walrus\fwalrus", b.id);
    await add("loose.pdf", "walrus without a page");
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 2, failed: 0, skipped: 0 });
    const hits = await store.search(WS, "walrus", { files: true });
    expect(hits.map((h) => [h.title, h.attachment?.filename, h.attachment?.page]).sort()).toEqual([
      ["A", "one.pdf", 2],
      ["B", "copy.pdf", 2],
    ]);
  });

  it("leaves out trashed files and files of trashed documents", async () => {
    const { store, runtime, source, add } = await setup();
    const a = await runtime.ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await runtime.ops.doc.create({ workspaceId: WS, title: "B" });
    const pdf = await add("a.pdf", "walrus", a.id);
    await add("b.pdf", "walrus tusks", b.id);
    await indexAttachmentTexts(source, fake);
    const found = async () =>
      (await store.search(WS, "walrus", { files: true })).map((h) => h.attachment?.filename).sort();
    expect(await found()).toEqual(["a.pdf", "b.pdf"]);
    await runtime.ops.attachment.delete({ id: pdf.id });
    expect(await found()).toEqual(["b.pdf"]);
    await runtime.ops.doc.delete({ id: b.id });
    expect(await found()).toEqual([]);
  });

  it("reads the text back, replaces it, and survives a rebuild of the derived tables", async () => {
    const { store, runtime, source, add } = await setup();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "A" });
    const pdf = await add("a.pdf", "first page\fsecond page", doc.id);
    await indexAttachmentTexts(source, fake);
    expect(await runtime.ops.attachment.getText({ id: pdf.id })).toEqual({
      attachmentId: pdf.id,
      status: "ready",
      source: "text-layer",
      pageCount: 2,
      pages: [
        { page: 1, text: "first page" },
        { page: 2, text: "second page" },
      ],
    });

    await rebuildDerived(store.db);
    expect((await store.search(WS, "second", { files: true }))[0]?.attachment?.page).toBe(2);

    await store.ports.db.write(async (tx) => {
      await tx.attachmentTexts!.put({
        sha256: pdf.sha256,
        status: "ready",
        source: "ocr",
        engine: "other",
        engineVersion: "2",
        pages: [{ page: 1, text: "recognised" }],
        error: null,
        updatedAt: "2026-12-07T00:00:00.000Z",
      });
    });
    expect(await store.search(WS, "second", { files: true })).toEqual([]);
    expect((await store.search(WS, "recognised", { files: true }))[0]?.attachment?.page).toBe(1);
    expect((await runtime.ops.attachment.getText({ id: pdf.id })).source).toBe("ocr");
  });

  it("drops the text with the last attachment that has the bytes", async () => {
    const { store, runtime, source, add } = await setup();
    const first = await add("a.pdf", "walrus");
    const second = await add("copy.pdf", "walrus");
    await indexAttachmentTexts(source, fake);
    const pages = () =>
      store.db.getAll("SELECT page FROM attachment_text_pages WHERE sha256 = ?", [first.sha256]);
    const purge = async (id: string) => {
      await runtime.ops.attachment.delete({ id });
      await runtime.ops.attachment.purge({ id });
    };
    await purge(first.id);
    expect(await pages()).toHaveLength(1);
    await purge(second.id);
    expect(await pages()).toEqual([]);
    expect(await store.db.getAll("SELECT rowid FROM attachment_fts")).toEqual([]);
    expect(await store.db.getAll("SELECT sha256 FROM attachment_texts")).toEqual([]);
  });

  it("keeps the lines of recognised text, and hands a better reader the files of another", async () => {
    const { store, source, add } = await setup();
    const pdf = await add("scan.pdf", "printed");
    await indexAttachmentTexts(source, fake);
    expect(await source.pending({ limit: 10 })).toEqual([]);
    expect(await source.pending({ limit: 10, supersedes: ["other"] })).toEqual([]);
    expect(await source.pending({ limit: 10, supersedes: ["other", "fake"] })).toEqual([
      { sha256: pdf.sha256, contentType: "application/pdf", filename: "scan.pdf" },
    ]);
    const lines: AttachmentTextLine[] = [
      { text: "handwritten", box: [0.1, 0.2, 0.5, 0.05], confidence: 0.9 },
    ];
    await source.put({
      sha256: pdf.sha256,
      status: "ready",
      source: "ocr",
      engine: "ocr",
      engineVersion: "1",
      pages: [
        { page: 1, text: "handwritten", lines },
        { page: 2, text: "printed" },
      ],
      error: null,
      updatedAt: "2026-12-08T00:00:00.000Z",
    });
    expect((await source.get!(pdf.sha256))?.pages).toEqual([
      { page: 1, text: "handwritten", lines },
      { page: 2, text: "printed" },
    ]);
    expect(await source.pending({ limit: 10, supersedes: ["fake"] })).toEqual([]);
    expect(await store.db.getAll("SELECT count(*) AS n FROM attachment_fts")).toEqual([{ n: 2 }]);
  });

  it("wakes a live search when a file's text arrives", async () => {
    const { store, runtime, source, add } = await setup();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "A" });
    await add("a.pdf", "narwhal", doc.id);
    const live = store.live(queries.search(WS, "narwhal", { files: true }));
    try {
      await nextLive(live, (hits) => hits.length === 0);
      await indexAttachmentTexts(source, fake);
      const hits = await nextLive(live, (found) => found.length === 1);
      expect(hits[0]?.attachment?.filename).toBe("a.pdf");
    } finally {
      live.close();
    }
  });
});
