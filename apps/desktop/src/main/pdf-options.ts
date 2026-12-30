import type { PdfOptions } from "@lydie/platform";

const MM_PER_INCH = 25.4;
const DEFAULT_MARGIN_MM = 18;

const FOOTER =
  '<div style="width:100%;font-size:8px;color:#888;text-align:center;font-family:system-ui,sans-serif">' +
  '<span class="pageNumber"></span> / <span class="totalPages"></span></div>';

// What Chromium's printToPDF takes for `options`.
export function printOptions(options: PdfOptions) {
  const margin = (options.margin ?? DEFAULT_MARGIN_MM) / MM_PER_INCH;
  return {
    pageSize: options.paper === "letter" ? "Letter" : "A4",
    landscape: options.landscape ?? false,
    printBackground: true,
    margins: { top: margin, bottom: margin, left: margin, right: margin },
    displayHeaderFooter: options.pageNumbers ?? false,
    headerTemplate: "<span></span>",
    footerTemplate: FOOTER,
  } as const;
}
