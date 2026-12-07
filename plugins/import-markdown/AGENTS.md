# AGENTS.md - @lydie/plugin-import-markdown

Built-in plugin: imports a folder of Markdown files (an Obsidian vault, a Lydie export) through
Settings → Import and export.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- It only reads files into an `ImportPlan`; `runImport` (`@lydie/plugin-api/import`) writes it. Never write
  documents here.
- Bodies are changed only where they embed an imported file, through `app.editor.fromMarkdown` /
  `toMarkdown`, so everything else keeps its bytes.

## What it does

`ctx.importers.register({ id: "markdown", accept: [".zip", ".md", ".markdown"], read })`.

`readMarkdownFiles(files, context)` → `ImportPlan` (`planFromEntries`):

- Everything inside one folder (a zipped vault): that folder is the root page's title.
  Otherwise the zip's name, or "Markdown".
- `.md` / `.markdown` files are pages, titled by file name; folders with notes in them are pages;
  a note named like its folder, beside it (`Projects.md`) or inside it (`Projects/Projects.md`),
  is that page. Siblings by title, or as a Lydie export's `.lydie/order.json` has them. Other
  hidden files and folders (`.obsidian`, `.lydie`) are skipped.
- Frontmatter (`app.editor.splitFrontmatter`) becomes properties; a UUID `id` (a Lydie export's
  own) is dropped, values a document cannot hold are left out with a warning, a `cover` that
  names an imported file points at it.
- Other files are attachments. Embeds (`![[photo.png]]`) and images alone in a paragraph
  (`![](assets/photo.png)`) that resolve to one, by path from the top, path from the note, or a
  name found once, become embeds of `importFileRef` (`rewriteAttachments`). Links between notes
  stay as written and resolve by title. Types come from the contract's shared table
  (`contentTypeOfFile`); shortcuts, programs and OS files are left out (`skipUnattachable`).
- A `.base` file makes the folder of its pages a collection (`collections.ts`): the folder it is
  named after and sits in (`Tasks/Tasks.base`, where Lydie writes it), else the folder its
  `file.inFolder("…")` filter names. It is read by `readBase`, the file bridge's reader, into the
  page's `database.definition` (properties, views, settings), so an export comes back as the
  folder would open. Properties and views get new ids; the documents the file names by id (a
  relation's collection, row templates) become the import's pages, matched by the `id` in their
  frontmatter. A row's relation and files values (links in the file) move to `values`; its other
  values are its frontmatter. A `.base` file that names no folder of the import (an Obsidian base
  over tags) is left out with a warning.
- `.canvas` files are left out with a warning.

## Tests

`bun test`: `read.test.ts` (folders and folder notes, frontmatter, files, collections, order, no
notes; `rewriteAttachments`). An export read back and written into another workspace:
`apps/web/src/export-import.test.ts`.
