import type {
  AttachmentTextLine,
  AttachmentTextRecord,
  PendingAttachmentText,
} from "@lydie/contract";

import type { Blob, Db } from "./ports.ts";

export type RecognizedText = {
  source: "text-layer" | "ocr";
  pages: readonly { page: number; text: string; lines?: readonly AttachmentTextLine[] }[];
};

// Reads the text out of a file's bytes. Each shell brings the ones it can run (pdf.js for a
// PDF's own text; an OCR engine where there is one).
export type TextRecognizer = {
  engine: string;
  engineVersion: string;
  // Engines whose records this one replaces: it reads what they read and more (OCR over a PDF's
  // own text), so their files are read again, once.
  supersedes?: readonly string[];
  accepts(file: { contentType: string; filename: string }): boolean;
  // Null: nothing to read in this file.
  recognize(
    data: Uint8Array,
    file: { contentType: string; filename: string },
    options: { signal?: AbortSignal },
  ): Promise<RecognizedText | null>;
};

export type IndexAttachmentTextsOptions = {
  signal?: AbortSignal;
  batchSize?: number;
  now?: () => string;
  // Bytes above this are left alone (not recorded, so a later reader may take them).
  maxBytes?: number;
};

export type IndexAttachmentTextsResult = { read: number; failed: number; skipped: number };

const MAX_BYTES = 100 * 1024 * 1024;
// A page of dense print is about 5,000 characters; this keeps a pathological file from filling
// the index.
const MAX_PAGE_CHARS = 100_000;

// Where the files and their recorded text are: a database and its bytes, here or behind a
// window's backend.
export type AttachmentTextSource = {
  // Bytes with no record yet, by SHA-256 ascending, one entry per SHA-256.
  pending(options: {
    after?: string;
    limit: number;
    supersedes?: readonly string[];
  }): Promise<PendingAttachmentText[]>;
  // Null: not on this device.
  bytes(sha256: string): Promise<Uint8Array | null>;
  // The record there is, for a reader that supersedes others.
  get?(sha256: string): Promise<AttachmentTextRecord | null>;
  put(record: AttachmentTextRecord): Promise<void>;
};

// Derived rows: nothing is journaled, queued for upload or published.
export function attachmentTextSource(
  ports: { db: Db; blob: Blob },
  workspaceId: string,
): AttachmentTextSource {
  return {
    pending: (options) =>
      ports.db.read(async (tx) => (await tx.attachmentTexts?.pending(workspaceId, options)) ?? []),
    bytes: (sha256) => ports.blob.get(sha256),
    get: (sha256) => ports.db.read(async (tx) => (await tx.attachmentTexts?.get(sha256)) ?? null),
    put: (record) =>
      ports.db.write(async (tx) => {
        await tx.attachmentTexts?.put(record);
      }),
  };
}

// Reads the text of every file that has none recorded and whose bytes are here, one file at a
// time, and records it. A file that cannot be read is recorded as such, so it is not tried on
// every run; bytes that are not on this device are skipped and tried again next time. A reader
// that supersedes another and finds nothing keeps what the other read, under its own name.
export async function indexAttachmentTexts(
  source: AttachmentTextSource,
  recognizer: TextRecognizer,
  options: IndexAttachmentTextsOptions = {},
): Promise<IndexAttachmentTextsResult> {
  const batchSize = options.batchSize ?? 50;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const now = options.now ?? (() => new Date().toISOString());
  const result = { read: 0, failed: 0, skipped: 0 };
  let after: string | undefined;
  for (;;) {
    if (options.signal?.aborted) return result;
    const cursor = after;
    const batch = await source.pending({
      ...(cursor === undefined ? {} : { after: cursor }),
      limit: batchSize,
      ...(recognizer.supersedes?.length ? { supersedes: recognizer.supersedes } : {}),
    });
    if (batch.length === 0) return result;
    for (const file of batch) {
      if (options.signal?.aborted) return result;
      after = file.sha256;
      if (!recognizer.accepts(file)) {
        result.skipped++;
        continue;
      }
      const data = await source.bytes(file.sha256);
      if (!data || data.byteLength > maxBytes) {
        result.skipped++;
        continue;
      }
      const record: AttachmentTextRecord = {
        sha256: file.sha256,
        status: "none",
        source: null,
        engine: recognizer.engine,
        engineVersion: recognizer.engineVersion,
        pages: [],
        error: null,
        updatedAt: now(),
      };
      try {
        const signal = options.signal;
        const recognized = await recognizer.recognize(data, file, signal ? { signal } : {});
        if (options.signal?.aborted) return result;
        const pages = (recognized?.pages ?? [])
          .map((p) => ({
            page: p.page,
            text: tidy(p.text),
            ...(p.lines?.length ? { lines: [...p.lines] } : {}),
          }))
          .filter((p) => p.text !== "");
        if (recognized && pages.length > 0) {
          record.status = "ready";
          record.source = recognized.source;
          record.pages = pages;
        }
        result.read++;
      } catch (error) {
        if (options.signal?.aborted) return result;
        record.error = error instanceof Error ? error.message : String(error);
        result.failed++;
      }
      if (record.status === "none" && recognizer.supersedes?.length) {
        const previous = await source.get?.(file.sha256);
        if (previous?.status === "ready") {
          record.status = "ready";
          record.source = previous.source;
          record.pages = previous.pages;
        }
      }
      await source.put(record);
    }
  }
}

export type KeepAttachmentTextsOptions = {
  // Tells when the workspace's files changed (a live `attachment.list`); returns how to stop.
  onFilesChanged(listener: () => void): () => void;
  // After the last change, so a paste of several files is one run. Default 1500.
  settleMs?: number;
  onError?(error: unknown): void;
};

// Reads files as they arrive, starting with the ones already here: one run at a time, and one
// more when files changed during a run. Returns a function that stops it.
export function keepAttachmentTexts(
  source: AttachmentTextSource,
  recognizer: TextRecognizer,
  options: KeepAttachmentTextsOptions,
): () => void {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;

  const run = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await indexAttachmentTexts(source, recognizer, { signal: abort.signal });
    } catch (error) {
      if (!abort.signal.aborted) options.onError?.(error);
    } finally {
      running = false;
      if (again && !abort.signal.aborted) {
        again = false;
        schedule();
      }
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), options.settleMs ?? 1500);
  };

  const off = options.onFilesChanged(schedule);
  schedule();
  return () => {
    abort.abort();
    clearTimeout(timer);
    off();
  };
}

function tidy(text: string): string {
  return text
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_PAGE_CHARS);
}

// The parts of pdf.js this needs, so the runtime does not depend on it: the shell opens the
// document with its own build (the browser's worker, Node's legacy build).
export type PdfTextDocument = {
  numPages: number;
  getPage(n: number): Promise<{
    getTextContent(): Promise<{ items: readonly unknown[] }>;
    cleanup?(): unknown;
  }>;
};

export type OpenPdf = (
  data: Uint8Array,
) => Promise<{ document: PdfTextDocument; close(): Promise<void> | void }>;

const MAX_PDF_PAGES = 2000;

export function isPdf(file: { contentType: string; filename: string }): boolean {
  return file.contentType === "application/pdf" || /\.pdf$/i.test(file.filename);
}

// The text a PDF carries. Scanned pages have none and come back empty.
export function createPdfTextRecognizer(open: OpenPdf, engineVersion: string): TextRecognizer {
  return {
    engine: "pdf-text-layer",
    engineVersion,
    accepts: isPdf,
    async recognize(data, _file, { signal }) {
      const { document, close } = await open(data);
      try {
        const pages: { page: number; text: string }[] = [];
        const count = Math.min(document.numPages, MAX_PDF_PAGES);
        for (let n = 1; n <= count; n++) {
          if (signal?.aborted) break;
          const page = await document.getPage(n);
          const content = await page.getTextContent();
          pages.push({ page: n, text: pdfPageText(content.items) });
          page.cleanup?.();
        }
        return { source: "text-layer", pages };
      } finally {
        await close();
      }
    },
  };
}

// pdf.js hands a page's text over as runs; `hasEOL` marks the end of a line.
export function pdfPageText(items: readonly unknown[]): string {
  let text = "";
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const { str, hasEOL } = item as { str?: unknown; hasEOL?: unknown };
    if (typeof str === "string") text += str;
    if (hasEOL === true) text += "\n";
  }
  return text;
}
