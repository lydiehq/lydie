// Search finds the text inside attached PDFs. The window reads it: pdf.js and its worker are
// here already (the viewer's), on the web and in the desktop app alike, and the database takes
// the result through the backend. Only files whose bytes are on this device are read.
import type { Backend } from "@lydie/plugin-api";
// The subpath: a desktop window does not load the rest of the runtime.
import {
  createPdfTextRecognizer,
  indexAttachmentTexts as indexTexts,
} from "@lydie/runtime/attachment-text";
import type { OpenPdf, TextRecognizer } from "@lydie/runtime/attachment-text";

// Bump when what is read from a PDF changes, so records can be told apart.
const PDF_TEXT_VERSION = "1";
// After the last change to the workspace's files, so a paste of several is one run.
const SETTLE_MS = 1500;

const openPdf: OpenPdf = async (data) => {
  const { loadPdfJs } = await import("@lydie/ui");
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data });
  try {
    return { document: await task.promise, close: () => task.destroy() };
  } catch (error) {
    await task.destroy();
    throw error;
  }
};

export type IndexTextsOptions = { recognizer?: TextRecognizer; settleMs?: number };

// Reads files as they arrive, starting with the ones already here. Returns a function that
// stops it.
export function indexAttachmentTexts(
  backend: Pick<Backend, "info" | "live" | "attachments">,
  options: IndexTextsOptions = {},
): () => void {
  const texts = backend.attachments.texts;
  if (!texts) return () => {};
  const recognizer = options.recognizer ?? createPdfTextRecognizer(openPdf, PDF_TEXT_VERSION);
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
      await indexTexts(texts, recognizer, { signal: abort.signal });
    } catch (error) {
      console.error("[attachment-texts]", error);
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
    timer = setTimeout(() => void run(), options.settleMs ?? SETTLE_MS);
  };

  const files = backend.live("attachment.list", { workspaceId: backend.info.workspaceId });
  const off = files.subscribe(schedule);
  schedule();
  return () => {
    abort.abort();
    clearTimeout(timer);
    off();
  };
}
