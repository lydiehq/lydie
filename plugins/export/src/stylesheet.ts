// One stylesheet for every way a page leaves the app: the HTML file, the PDF and the printed
// sheet. Everything is under `.lydie-export`, so it can sit in the app's own document (the print
// path and the dialog's preview) without touching the app. The class names are the ones
// `app.editor.toHtml` writes.
export const EXPORT_CSS = `
.lydie-export {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 10.5pt;
  line-height: 1.55;
  color: #1c1c1e;
  background: #fff;
  overflow-wrap: break-word;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.lydie-export * { box-sizing: border-box; }
.lydie-export .page-title { font-size: 22pt; line-height: 1.2; font-weight: 650; margin: 0 0 0.5em; }
.lydie-export h1, .lydie-export h2, .lydie-export h3, .lydie-export h4, .lydie-export h5, .lydie-export h6 {
  line-height: 1.3; font-weight: 600; margin: 1.4em 0 0.4em; break-after: avoid; page-break-after: avoid;
}
.lydie-export h1 { font-size: 17pt; }
.lydie-export h2 { font-size: 14pt; }
.lydie-export h3 { font-size: 12pt; }
.lydie-export h4, .lydie-export h5, .lydie-export h6 { font-size: 10.5pt; }
.lydie-export p { margin: 0 0 0.7em; orphans: 3; widows: 3; }
.lydie-export a { color: #1d4ed8; text-decoration: underline; text-underline-offset: 2px; }
.lydie-export .wikilink { color: inherit; text-decoration: none; }
.lydie-export ul, .lydie-export ol { margin: 0 0 0.7em; padding-left: 1.5em; }
.lydie-export li > p { margin-bottom: 0.25em; }
.lydie-export ul.task-list { list-style: none; padding-left: 0.2em; }
.lydie-export li.task-item { display: flex; gap: 0.5em; align-items: baseline; }
.lydie-export li.task-item > input { margin: 0; flex: none; }
.lydie-export blockquote { margin: 0 0 0.7em; padding-left: 1em; border-left: 3px solid #d4d4d8; color: #52525b; }
.lydie-export hr { border: 0; border-top: 1px solid #e4e4e7; margin: 1.4em 0; }
.lydie-export code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; background: #f4f4f5; border-radius: 3px; padding: 0.1em 0.3em; }
.lydie-export pre { background: #f4f4f5; border-radius: 6px; padding: 0.8em 1em; margin: 0 0 0.9em; white-space: pre-wrap; break-inside: avoid; }
.lydie-export pre code { background: none; padding: 0; }
.lydie-export mark { background: #fef08a; }
.lydie-export img { max-width: 100%; height: auto; break-inside: avoid; }
.lydie-export img[data-align="center"] { display: block; margin-left: auto; margin-right: auto; }
.lydie-export img[data-align="right"] { display: block; margin-left: auto; }

.lydie-export .tableWrapper, .lydie-export .collection { margin: 0 0 1em; }
.lydie-export table { width: 100% !important; min-width: 0 !important; border-collapse: collapse; table-layout: auto; font-size: 9.5pt; }
.lydie-export thead { display: table-header-group; }
.lydie-export tfoot { display: table-row-group; }
.lydie-export tr { break-inside: avoid; page-break-inside: avoid; }
.lydie-export th, .lydie-export td { text-align: left; vertical-align: top; padding: 0.45em 0.6em; border-bottom: 1px solid #e4e4e7; }
.lydie-export th { font-weight: 600; border-bottom: 1.5px solid #a1a1aa; }
.lydie-export [data-align="center"] { text-align: center; }
.lydie-export [data-align="right"], .lydie-export .number { text-align: right; font-variant-numeric: tabular-nums; }
.lydie-export tfoot td { border-bottom: 0; border-top: 1.5px solid #a1a1aa; font-weight: 600; }
.lydie-export .summary-name { font-weight: 400; color: #71717a; margin-right: 0.4em; }
.lydie-export .collection-title { font-size: 9pt; color: #71717a; margin: 0 0 0.3em; }
.lydie-export .collection-empty { color: #71717a; font-size: 9.5pt; }

.lydie-export .page-properties { display: grid; grid-template-columns: max-content 1fr; gap: 0.25em 1.5em; margin: 0 0 1.4em; font-size: 9.5pt; }
.lydie-export .page-properties dt { color: #71717a; }
.lydie-export .page-properties dd { margin: 0; }

.lydie-export .callout { border: 1px solid #e4e4e7; border-radius: 6px; padding: 0.7em 0.9em; margin: 0 0 0.9em; break-inside: avoid; background: #fafafa; }
.lydie-export .callout-title { display: flex; align-items: center; gap: 0.4em; font-weight: 600; margin-bottom: 0.3em; }
.lydie-export .callout-body > :last-child { margin-bottom: 0; }
.lydie-export details.toggle { margin: 0 0 0.7em; }
.lydie-export details.toggle > summary { font-weight: 600; }
.lydie-export .columns { display: flex; gap: 1.5em; margin: 0 0 0.7em; }
.lydie-export .column { flex-basis: 0; min-width: 0; }
.lydie-export .math-block { text-align: center; margin: 0 0 0.9em; }
.lydie-export .footnote { display: flex; gap: 0.5em; font-size: 9pt; color: #52525b; }
.lydie-export .embed { color: #71717a; font-size: 9.5pt; margin: 0 0 0.7em; }
.lydie-export pre.raw, .lydie-export .raw { color: #71717a; }
`;

const SHEETS = { a4: "A4", letter: "letter" } as const;

// The sheet for a browser's own printing (the PDF made by the desktop app takes its paper and
// margins as options instead).
export function sheetCss(paper: "a4" | "letter", marginMm: number): string {
  return `@page { size: ${SHEETS[paper]}; margin: ${marginMm}mm; }`;
}
