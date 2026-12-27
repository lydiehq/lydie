# AGENTS.md - @lydie/plugin-import-evernote

Built-in plugin: imports Evernote exports (.enex, one per notebook) through Settings → Import and
export.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- It only reads files into an `ImportPlan`; `runImport` (`@lydie/plugin-api/import`) writes it, through
  operations, in every kind of workspace. Never write documents here.
- An export is never read whole. It holds every attachment as base64 inside the XML and can be
  many gigabytes: `enex.ts` searches the file through a moving window, keeps only where each
  attachment's data is, and decodes it from that slice when `runImport` asks for the file. Do not
  hold a note's attachments, or the bodies of notes already converted, in memory.
- The parser (`read.ts` and what it imports) is loaded only when someone imports.

## What it does

`ctx.importers.register({ id: "evernote", accept: [".enex"], read })`. The dialog's instructions say
how to export a notebook from Evernote's desktop app.

`readEvernoteExport(files, context)` → `ImportPlan` (`rootTitle` "Evernote"):

- Each file is a notebook: a collection titled as the file, whose pages are its notes in the
  export's order. Evernote exports no stacks. Properties, each only when a note has it: Tags
  (multi-select; a tag written in another case is the same tag), Created, Updated and Reminder
  (dates with the time, converted from UTC to this computer's clock), Source (url) and Author (text,
  only when the notebook has more than one).
- `enex.ts`, `readEnex(blob)`: an async generator of notes. Both orders of a note's fields are read
  (version 10: dates before the body; before it: body first). `<data>` and `<alternate-data>` are
  skipped by offset; CDATA is skipped too, so a body that says `</note>` ends nothing. An
  attachment's MD5 (`md5.ts`; Web Crypto has none) is computed only when the note's body has an
  `en-media`. A file that is not an export, or ends inside a note, throws `EnexError`: the notes
  before the cut are kept, with a warning.
- `body.ts`, `prepareBody(enml, ctx)`: the body in the editor's HTML, then `app.editor.fromHtml`.
  A `div` per line becomes a paragraph and an empty one the space between two; lists written
  beside their item (or in an item of their own) are nested in it; checklists
  (`--en-todo`/`--en-checked`) and `en-todo` checkboxes become task lists; code blocks
  (`-en-codeblock`, `--en-syntaxLanguage`) become `pre`; highlights marks; `en-media` an embed of
  `importFileRef`, lifted out of the line it is in; tasks (kept beside the body, in `<task>`) a task
  list where their group's placeholder is; `en-crypt` its hint and the cipher text in a code block,
  with a warning.
- Attachments are files of their note's page, named as the export names them, else by type
  ("image.png"). One the body does not show is embedded after the text, as Evernote lists it.
- Links between notes (`evernote:///view/…`, evernote.com/shard/…) hold ids the export does not
  have. A link leads to the note titled as the link's text (`Titles` in `read.ts`, across all the
  files picked): the title is given its page's id before the note is read, so notes are converted
  as they come. Links whose title no note has, or several have, keep their Evernote address, with
  one warning counting them.

## Tests

`bun test`: `enex` (both field orders, attachments decoded through windows smaller than a note,
a cut file, a file that is no export), `body` (each transform on ENML as exports have it) and
`read` (two notebooks: collections, values, files, links). Read by the importer, converted by the
editor and written by `runImport`: `apps/web/src/evernote-import.test.ts`.
[Yarle](https://github.com/akosbalasko/yarle)'s `test/data` has about a hundred real exports
(MIT) to try a change against; none are vendored here.

## Not yet

Location, the note's source application, an attachment's recognised text (`<recognition>`, for
search), text colours and fonts, and a zip of .enex files.
