// oxlint-disable-next-line typescript/triple-slash-reference -- packages that type-check this file through @lydie/ui need the `?url` declaration too
/// <reference path="./asset-url.d.ts" />
// pdf.js, loaded the first time a PDF is shown: about 1.7 MB with its worker, which no page without
// a PDF should pay for. The worker is a file of the build (`?url`), so it runs under the app's
// `worker-src 'self'`; pdf.js 6 compiles nothing with eval, so the CSP needs nothing else.
import type * as PdfJs from "pdfjs-dist";

export type PdfJsModule = typeof PdfJs;

let loading: Promise<PdfJsModule> | null = null;

export function loadPdfJs(): Promise<PdfJsModule> {
  if (!loading) {
    const started = Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]).then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    });
    // A failed chunk load (offline, a deploy in between) is tried again next time.
    started.catch(() => {
      if (loading === started) loading = null;
    });
    loading = started;
  }
  return loading;
}
