# AGENTS.md - @lydie/plugin-import-notion

Built-in plugin: imports a Notion export (the HTML one) through Settings → Import and export.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- It only reads files into an `ImportPlan`; `runImport` (`@lydie/plugin-api/import`) writes it, through operations,
  in every kind of workspace. Never write documents here.
- User-facing words are the app's: collection and page for what is made; Notion's own words
  (database, property type) only for what the export holds.
- The parser (`read.ts` and what it imports) is loaded only when someone imports.

## What it does

`ctx.importers.register({ id: "notion", accept: [".zip", ".html"], read })`. The dialog's
instructions say how to export from Notion: HTML, and for a page "Include subpages", which Notion
turns off every time.

`readNotionExport(files, context)` → `ImportPlan` (`rootTitle` "Notion"):

- Files (`importEntries` with `stripRoot` "Export-<uuid>/"): Notion's zip holds a zip per part.
  A Markdown & CSV export is refused with `MARKDOWN_EXPORT` (it loses property types and
  relations); index.html is skipped.
- Notion changed the export in 2025, and both shapes are read. Since then: folders have the title
  without the id ("Tasks", or "Tasks 98cb-6c30" when another page beside it has the title), type
  icons are files (`icons/burst_gray.svg`, which people can change, so a hint only), emoji are in
  `data-emoji`, callouts are `aside`, a database's own page has a `.page-body` with the bare table,
  links go to app.notion.com/p/…, and each database has a CSV. `test/today.ts` writes that shape.
- Pages (`page.ts`, `readPage`): title (`<title>`, untruncated), emoji icon, cover, a row's
  `table.properties` (`PropertyCell`: Notion type from `property-row-<type>`, text, options with
  colours, checkbox, links, `<time>`s, people), the table of a database page, inline databases'
  tables (block id, title, columns, and every row with its cells, typed by how they are written and
  the icon), and the sub-pages and databases in the order shown.
- CSVs (`tables.ts`, `readCsvDatabases`): every row and property, also those the exported view
  filters or hides, as text without ids. "X <id>_Source <id>.csv" is a data source: one is the
  database itself, several are databases in it.
- Tree (`tree.ts`, `readTree`): one `Node` per page, row and database, by Notion's id where there is
  one. `folderKeys` says whose insides a folder has: its id, its short id, the page or CSV beside it
  with the title (of several, the one whose links lead there), a data source; else the folder is a
  page (a teamspace; one alone at the top is dropped) or an old export's inline database.
  Each inline table shows one database: the one with its block's id, else the one its rows are in,
  else the one with its title and columns (a linked view that matches nothing), else one made of
  what the views show, with a warning. Rows no page is there for come from the tables and the CSV;
  a CSV line finds its row by title, then by how many values agree. A page in a database's folder
  that its CSV leaves out is a row template (`ImportDatabase.templates`). An export without
  folders takes its parents from tables, CSVs and links to sub-pages.
- An export without subpages (Notion's default for a page) has all rows and properties, and the
  `WITHOUT_SUBPAGES` warning first.
- Databases (`schema.ts`, `buildDatabase`): property order from the tables, then the rows (an
  order-keeping merge), then the CSV; the title's name is the CSV's first column, a table's title
  column, or the column the rows leave out. A property's type is what the rows' pages say, else a
  table, else read from the CSV's text (`inferColumn`); one only in the CSV and always empty is left
  out (a button). Types: text, number
  (percent, currency or commas from how values are written), select, multi-select, status
  (groups guessed from option names, listed to do → in progress → complete), date (time and range
  flags from the values; `dates.ts`, day-first inferred from the export), checkbox, url, email,
  phone, files (export files become `importFileRef`s), relation (to the database most linked
  rows belong to; without links, the one with the property's name; none in the export: text, with
  a warning. A link finds its row by path or Notion id, else by title among rows only a CSV has,
  which have no id; links that find nothing are counted in a warning. Page icons in links and
  table titles are not part of the title), unique id (prefix from "TASK-12"). People become a
  multi-select of names, created/edited by text, created/edited time dates, formulas and rollups
  their results (number, checkbox, date or text); each with one warning per property.
- Two-way relations (`relations.ts`, `pairRelations`): the export has a property on each side and
  nothing that connects them. Two relations between the same databases (or in one) with exactly the
  same links, and no third with them, become one two-way relation. Those that share at least half
  their links, or match several, stay one-way with a warning.
- Second pass (`body.ts`, `prepareBody`): the body in the editor's HTML, then
  `app.editor.fromHtml`. Callouts (kind from the icon), toggles (closed toggles, `[!toggle]-`,
  whose first block is the line with its formatting; a toggle heading's line is the heading),
  to-dos (task lists), equations (TeX from KaTeX's annotation), code
  languages, columns, images and files of the export (embeds of `importFileRef`), links to pages
  (wiki links to `importLink`, also notion.so addresses), inline databases (embeds of
  `importDatabaseEmbed`), background highlights (text colours dropped), and Notion's quirks:
  one list per item merged, `div.indented` unwrapped, a stray break before formatting removed,
  two breaks split a paragraph. A body that fails to convert is left empty with a warning.

## Tests

`bun test`: `names`, `dates`, `body` (each transform on export-shaped HTML), `today` (exports as
Notion writes them now: with, without subpages and without folders, linked views, same titles, data
sources, templates, CSVs), `read` (the shape before 2025: an inline and a full-page database,
relations, files, the Markdown & CSV refusal, a lone teamspace folder) and `fixture` (Obsidian
Importer's real test export, `test/fixtures/notion-testspace.zip`, MIT, see `test/fixtures/LICENSE`,
read from its zip). When Notion's export changes again, export a page with inline databases from
Notion and compare: nothing else tells.
The editor conversion and `runImport` are tested in @lydie/app.

## Not yet

Notion's API (OAuth) import, which keeps views, formulas and comments (the HTML export has
only a formula's results, never its expression, so formulas come in as values); the Markdown & CSV
export.
