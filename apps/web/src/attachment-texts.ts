// Search finds the text inside attached PDFs. The window reads it: pdf.js and its worker are
// here already (the viewer's), on the web and in the desktop app alike, and the database takes
// the result through the backend. Only files whose bytes are on this device are read.
import type { Backend } from "@lydie/plugin-api";
// The subpath: a desktop window does not load the rest of the runtime.
import { createPdfTextRecognizer, keepAttachmentTexts } from "@lydie/runtime/attachment-text";
import type { OpenPdf, TextRecognizer } from "@lydie/runtime/attachment-text";

// Bump when what is read from a PDF changes, so records can be told apart.
const PDF_TEXT_VERSION = "1";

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

// Returns a function that stops it. Does nothing where the backend takes no texts (the desktop
// app reading files itself).
export function indexAttachmentTexts(
  backend: Pick<Backend, "info" | "live" | "attachments">,
  options: IndexTextsOptions = {},
): () => void {
  const texts = backend.attachments.texts;
  if (!texts) return () => {};
  return keepAttachmentTexts(
    texts,
    options.recognizer ?? createPdfTextRecognizer(openPdf, PDF_TEXT_VERSION),
    {
      onFilesChanged: (listener) =>
        backend
          .live("attachment.list", { workspaceId: backend.info.workspaceId })
          .subscribe(listener),
      onError: (error) => console.error("[attachment-texts]", error),
      ...(options.settleMs === undefined ? {} : { settleMs: options.settleMs }),
    },
  );
}
