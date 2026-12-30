# AGENTS.md - @lydie/plugin-export

Built-in plugin: save one page as a PDF, HTML or Markdown file, or print it.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Everything happens on this device: nothing is sent anywhere. A page is read through the backend's
  queries; there is no operation of its own (a read, like the CSV export of a view).
- All HTML from a page's content comes from `app.editor.toHtml` (safe to insert) or goes through
  `app.editor.escapeHtml`. The exported document carries no script.
- One stylesheet (`stylesheet.ts`, everything under `.lydie-export`) for the HTML file, the PDF,
  the printed sheet and the dialog's preview, so they cannot drift apart.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

- "Export…" and "Print…" in a page's ••• menu (group "share"), and the commands `export.export`
  (Mod+Shift+E) and `export.print`. The desktop app's File menu sends the same command ids.
- `ExportDialog.tsx` (overlay `export.dialog`, loaded on first use): format, paper (A4 or Letter,
  by region until chosen), title, page numbers (desktop PDF), and which of the page's properties
  to show: none until picked, remembered per collection (`settings.ts`, per device). The dialog
  has a fixed height, so nothing moves as options change.
- `Preview.tsx`, `paginate.ts`: the preview beside them is the page as sheets of the chosen
  paper at their real proportions, cut the way the print rules cut it (a block moves on whole, a
  heading goes with what follows, a table is cut between rows with its header on every sheet).
  It measures a hidden laid-out copy; the PDF and the printer cut for themselves by the same
  rules, so a sheet can differ by a line.
- `document.ts`: `readPage` (title, body, properties with their computed values through the
  page's own row), `renderBody` (two passes over `app.editor.toHtml`: collect math, collection
  embeds and attachments, then write them in as MathML, tables and inline data), `pageFragment`,
  `standaloneHtml`, `markdownFile`.
- Inline code that names a value of the page (`= this.total`) is written as the value, and an
  embedded view's "this page" filter stands for the exported page.
- `tables.ts`: `![[Tasks.base#View]]` as a table of the view's visible properties, every row,
  groups flattened, the view's summaries as a footer. A chart view keeps its label. A collection's
  own page gets its first view under the body.
- `run.ts`: `exportPage` (PDF through `app.pdf` on the desktop; in a browser, which has none, the
  print dialog saves it) and `printPage`.
- `print.ts`: prints from the app's own document (the CSP allows no frames): the page is added
  beside the app and shown for print only.

Not exported as drawn in the app: Mermaid diagrams (their source), page embeds (their name),
charts. There is no page-break block yet.
