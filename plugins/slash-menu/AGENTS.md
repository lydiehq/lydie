# AGENTS.md - @lydie/plugin-slash-menu

Built-in plugin: `/` menu items beyond the editor's blocks.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

Contributes slash items (a getter, re-read as the menu filters): Page (asks for a title in `slash-menu.new-page`, then the editor's `insertSubPage` creates a child of the open page and links it; nothing in an editor without `createSubPage`), Image or file (upload → attachment → `![[file]]` embed), Link to page and Embed page (a document picker overlay `slash-menu.pick`: before typing it lists the 5 most recently changed documents, `doc.recent`, leaving out the open one), Today's date, and the enabled commands of the registry that act on the open document (`scope: "document"`: rename, share, full width, …; group "Commands", shown only once the user types). App-wide commands such as "Collapse all documents" stay in the palette. Ranking (fuzzy title > keyword, recents first) lives in editor-view's `slash-ranking.ts`.

Files pasted or dropped into a page (`file-drop.ts`, an editor extension) go through the same upload as "Image or file" (`uploadInto`), embedded where they land: a paste at the caret, a drop between the blocks under the pointer (a block's upper half: before it; lower half: after it; then ProseMirror's `dropPoint`). A paste whose HTML holds text (Word, a web page with a picture of the text) is the editor's paste; a plain-text part alone is not (the Finder copies a file with its name as text). The insert position follows edits made while the files are stored, and the attachment belongs to the page of the editor that got the files (its doc view's `data-doc-id`), not the focused tab's. Each upload gets a file name no other attachment in the workspace has, trashed ones included (`upload.ts`, `uniqueFileName`: `image.png`, `image 2.png`, …), since embeds find attachments by name and every pasted screenshot is called `image.png`; names given to uploads still being stored count as taken. Tests: `file-drop.test.ts`, `upload.test.ts`; e2e "pasting and dropping files" in `apps/web/e2e/links-features.e2e.ts`.
