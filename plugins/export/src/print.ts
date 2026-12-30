// Printing from the app's own window: the page is put beside the app in the document, and for
// print only it is shown and the app hidden. No frame or second window is involved (the app's CSP
// allows no frames), and the system's print dialog does the rest, saving a PDF included.
import { EXPORT_CSS, sheetCss } from "./stylesheet.ts";

const ROOT = "lydie-print-root";

const printCss = (paper: "a4" | "letter", marginMm: number) => `
@media screen { .${ROOT} { display: none !important; } }
@media print {
  ${sheetCss(paper, marginMm)}
  html, body { height: auto !important; overflow: visible !important; background: #fff !important; }
  body > :not(.${ROOT}) { display: none !important; }
  .${ROOT} { display: block !important; }
}
${EXPORT_CSS}`;

async function imagesReady(root: HTMLElement): Promise<void> {
  await Promise.all(
    [...root.querySelectorAll("img")].map((img) => {
      img.loading = "eager";
      return img.complete ? null : img.decode().catch(() => {});
    }),
  );
}

// Resolves once the print dialog is closed. `fragment` is `app.editor.toHtml`'s (safe to insert).
export async function printFragment(
  fragment: string,
  options: { title: string; paper: "a4" | "letter"; marginMm: number },
): Promise<void> {
  const style = document.createElement("style");
  style.textContent = printCss(options.paper, options.marginMm);
  const root = document.createElement("div");
  root.className = `${ROOT} lydie-export`;
  root.innerHTML = fragment;
  // A browser names the PDF it saves after the document's title.
  const title = document.title;
  document.head.append(style);
  document.body.append(root);
  const done = new Promise<void>((resolve) => {
    window.addEventListener("afterprint", () => resolve(), { once: true });
  });
  try {
    await imagesReady(root);
    document.title = options.title;
    window.print();
    // Chromium returns from print() when the dialog closes, others at once: afterprint is what
    // says the dialog is gone in both.
    await done;
  } finally {
    document.title = title;
    root.remove();
    style.remove();
  }
}
