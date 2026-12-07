import { describe, expect, it } from "bun:test";

import {
  attachmentTextSource,
  createPdfTextRecognizer,
  indexAttachmentTexts,
  pdfPageText,
} from "./attachment-text.ts";
import type { TextRecognizer } from "./attachment-text.ts";
import { addAttachment } from "./attachments.ts";
import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const WS = "ws1";
const bytes = (text: string) => new TextEncoder().encode(text);

// "Files" whose bytes are their pages, separated by form feeds.
const fake: TextRecognizer = {
  engine: "fake",
  engineVersion: "1",
  accepts: (file) => file.contentType === "application/pdf",
  async recognize(data) {
    const text = new TextDecoder().decode(data);
    if (text === "broken") throw new Error("Not a PDF");
    return {
      source: "text-layer",
      pages: text.split("\f").map((page, i) => ({ page: i + 1, text: page })),
    };
  },
};

function setup() {
  const ports = createMemoryPorts();
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "u1" } });
  const add = (filename: string, contentType: string, data: string, documentId?: string) =>
    addAttachment(runtime, ports.blob, {
      workspaceId: WS,
      filename,
      contentType,
      data: bytes(data),
      ...(documentId ? { documentId } : {}),
    });
  return { ports, runtime, add, source: attachmentTextSource(ports, WS) };
}

describe("indexAttachmentTexts", () => {
  it("reads each file once and makes its pages searchable", async () => {
    const { ports, runtime, add, source } = setup();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "Recipes" });
    const pdf = await add(
      "cards.pdf",
      "application/pdf",
      "flour and sugar\fcinnamon rolls",
      doc.id,
    );
    await add("photo.png", "image/png", "pixels", doc.id);

    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 1, failed: 0, skipped: 1 });
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 0, failed: 0, skipped: 1 });

    const { hits } = await runtime.ops.doc.search({ workspaceId: WS, query: "cinnamon" });
    expect(hits).toEqual([
      expect.objectContaining({
        id: doc.id,
        title: "Recipes",
        attachment: { id: pdf.id, filename: "cards.pdf", page: 2 },
      }),
    ]);
    expect(hits[0]?.snippet).toContain("<mark>cinnamon</mark>");
  });

  it("returns the text page by page", async () => {
    const { ports, runtime, add, source } = setup();
    const pdf = await add("cards.pdf", "application/pdf", "one\ftwo\fthree");
    expect(await runtime.ops.attachment.getText({ id: pdf.id })).toEqual({
      attachmentId: pdf.id,
      status: "pending",
      source: null,
      pageCount: 0,
      pages: [],
    });
    await indexAttachmentTexts(source, fake);
    expect(await runtime.ops.attachment.getText({ id: pdf.id, fromPage: 2, toPage: 2 })).toEqual({
      attachmentId: pdf.id,
      status: "ready",
      source: "text-layer",
      pageCount: 3,
      pages: [{ page: 2, text: "two" }],
    });
  });

  it("records a file it cannot read, and does not try it again", async () => {
    const { ports, runtime, add, source } = setup();
    const pdf = await add("bad.pdf", "application/pdf", "broken");
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 0, failed: 1, skipped: 0 });
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 0, failed: 0, skipped: 0 });
    expect(ports.state.attachmentTexts.get(pdf.sha256)).toMatchObject({
      status: "none",
      error: "Not a PDF",
    });
    expect((await runtime.ops.attachment.getText({ id: pdf.id })).status).toBe("none");
  });

  it("leaves a file whose bytes are not here for a later run", async () => {
    const { ports, runtime, add, source } = setup();
    const pdf = await add("later.pdf", "application/pdf", "hello");
    await ports.blob.delete(pdf.sha256);
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 0, failed: 0, skipped: 1 });
    await ports.blob.put(pdf.sha256, bytes("hello"));
    expect(await indexAttachmentTexts(source, fake)).toEqual({ read: 1, failed: 0, skipped: 0 });
    expect((await runtime.ops.attachment.getText({ id: pdf.id })).status).toBe("ready");
  });

  it("leaves out files in the trash and files of trashed documents from search", async () => {
    const { ports, runtime, add, source } = setup();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "A" });
    const other = await runtime.ops.doc.create({ workspaceId: WS, title: "B" });
    const pdf = await add("a.pdf", "application/pdf", "walrus", doc.id);
    await add("b.pdf", "application/pdf", "walrus tusks", other.id);
    await indexAttachmentTexts(source, fake);
    const search = async () =>
      (await runtime.ops.doc.search({ workspaceId: WS, query: "walrus" })).hits.map(
        (h) => h.attachment?.filename,
      );
    expect((await search()).sort()).toEqual(["a.pdf", "b.pdf"]);
    await runtime.ops.attachment.delete({ id: pdf.id });
    expect(await search()).toEqual(["b.pdf"]);
    await runtime.ops.doc.delete({ id: other.id });
    expect(await search()).toEqual([]);
  });
});

describe("createPdfTextRecognizer", () => {
  it("joins a page's runs into lines and closes the document", async () => {
    let closed = 0;
    const recognizer = createPdfTextRecognizer(
      async () => ({
        document: {
          numPages: 2,
          getPage: async (n) => ({
            getTextContent: async () => ({
              items:
                n === 1
                  ? [
                      { str: "Hello", hasEOL: false },
                      { str: " world", hasEOL: true },
                      { str: "Bye" },
                    ]
                  : [{ type: "beginMarkedContent" }],
            }),
          }),
        },
        close: () => void closed++,
      }),
      "6",
    );
    expect(recognizer.accepts({ contentType: "application/octet-stream", filename: "A.PDF" })).toBe(
      true,
    );
    expect(
      await recognizer.recognize(new Uint8Array(), { contentType: "", filename: "" }, {}),
    ).toEqual({
      source: "text-layer",
      pages: [
        { page: 1, text: "Hello world\nBye" },
        { page: 2, text: "" },
      ],
    });
    expect(closed).toBe(1);
  });

  it("ignores items that are not text", () => {
    expect(pdfPageText([null, 3, { str: 4 }, { str: "a", hasEOL: true }, { str: "b" }])).toBe(
      "a\nb",
    );
  });
});
