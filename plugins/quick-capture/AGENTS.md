# AGENTS.md - @lydie/plugin-quick-capture

Built-in plugin: quick capture.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

Not out yet: `adminOnly`, so only Lydie admins get it, and the box shows the Admin badge.

Mod+Shift+I opens a small box that sends what is written to one of three places (`Target` in
`src/capture.ts`), each as one undoable step:

- **The inbox** (the default): the contract's `inbox.capture` (LYD-385), which appends `- HH:mm text` to a top-level "Inbox" note (named per device under the storage key `inbox`, created when missing). The web clipper (`apps/clipper`) and automations use the same operation through the API with a capture-only token; their captures have titles, which makes the inbox a collection (its pages are rows; these list items stay above the views as its text).
- **A new page** (`doc.create`): the first line with text is the title, the rest the body (`splitPage`); at the top level or under a page that is picked.
- **The end of a page** that is picked (`doc.updateBody` with an `append` edit).

The mode and each mode's destination are remembered per device (storage keys `mode`, `parent`, `appendTo`); a remembered page that is gone is no destination. `PagePicker` (plugin API) replaces the text while a page is picked; Escape there goes back to the text.

The box is the page editor at the size of a note (`CaptureEditor.tsx`): text styles, lists, to-dos, headings and links as typed or pasted, plus what plugins add to any editor (`EditorContributions.anywhere`: `@` mentions). No `/` menu, block handles or link popovers. What is sent is its Markdown (`app.editor.toMarkdown`), so the operations are the same as before.

Keys in the box: Enter is the editor's (a new line or list item), Mod+Enter sends and closes, Mod+Shift+Enter sends and opens the page, Mod+Alt+Enter sends and keeps the box open. Mod+1 to Mod+3 pick the mode and Mod+Shift+O the destination; in a browser tab those are the browser's, so their hints are hidden there (`app.bindingWorks`) and the buttons do it.

What is in a box that closes without sending (the editor's document) is kept in memory for five minutes and is there when the box opens again (`keepDraft`, `draftContent`).

While the box is empty it shows two things. In the desktop panel, text copied in another app since the panel was last up is offered ("Add what you copied", Tab or a click puts it in the editor; `app.copied`, absent elsewhere), once. In inbox mode, the last three of the inbox's own lines are listed under the box (`LatestInbox.tsx`, `latestLines`); a click opens the inbox.

The desktop's system-wide shortcut sends the command id `quick-capture.open` as a menu action. With a workspace open it goes to the capture panel, a small window of its own over other apps: there the overlay gets `standalone` and draws the same box without a dialog, a failure shows in the box (a panel has no toasts), and "open" shows the page in the app window. Otherwise it goes to the app window, which shows the dialog.
