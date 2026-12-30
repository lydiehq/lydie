# AGENTS.md - @lydie/plugin-home

Built-in plugin: the home page.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `backend.ops`, `app.storage`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.
- Nothing on the page needs setup, and a section with nothing to show is left out.

## What it does

Registers the view for `/` ("Home"), so it is the new-tab page, the command "Go to home",
and a "Home" sidebar entry (order 2; `aria-current` while the focused tab is the
home page; click opens here, Mod-click in a new tab). It answers "where was I" and "where do I write this":

- **A lead from another feature** (`home` contributions, e.g. the chats plugin's box to ask an
  agent): the first one whose `when` allows it takes the place of the find box. The sections
  under it stay.
- **Find box** (focused when the tab is): title matches first (fuzzy on title or path + title, lifted
  by recent opens here; `rankTitles`), then full-text hits (`doc.search`) not already listed, then
  "Create “…”" when no title matches exactly (offered once titles have loaded, so an early Enter
  does nothing). Arrow keys move, Enter opens here, Mod+Enter in
  a new tab, Mod+Alt+Enter or Shift+Enter to the side, Escape clears.
- **Start here**: one row linking to the workspace's Getting started page (`gettingStartedId`)
  while it exists and is not in the trash; left out otherwise, and never in "Jump back in". A
  hand-off gives the page the hosted workspace's derived id (`@lydie/sync`), so it is found there too.
- **Bring your notes in** (`ImportSuggestions.tsx`): while the workspace is new (its Getting
  started page exists and is not in the trash), one row per `importer` contribution by `order`
  ("Import from Notion", its `icon` on a tile centred on the icon column), which opens it in Settings (`settings` overlay, page `import-export`,
  path the importer's id). Each row has a "Dismiss" button (shown on hover or focus); dismissals
  are per device and workspace (storage key `importsDismissed:<workspaceId>`), and the section is
  gone once all are.
- **Connect an AI assistant** (`AssistantSuggestion.tsx`): under it, on the same condition, and
  only where an assistant can reach the workspace (a cloud workspace, or a folder with its local
  MCP server; not this browser's own workspace): one row, "Connect Claude", opening Settings →
  Agents & API (`settings` overlay, page `agents`). Dismissable per device and workspace
  (`assistantDismissed:<workspaceId>`).
- **Jump back in**: up to 8 documents, opened on this device first (newest first), then the
  workspace's recently changed ones (`doc.recent`, watched only while fewer than 8 were opened here).
  Each row shows its parent and when it last changed. Trashed documents drop out of the list.
  Right-click, the menu key (or Shift+F10) and a "…" button (in place of the time while the row is
  hovered or focused) open the sidebar tree's menu (`documentMenuItems` from the plugin API, with
  `documentMenu` contributions such as favorites); rename is inline in the row.

Opens are recorded per device and workspace (its storage key `recent:<workspaceId>`, at most 50) whenever a
document becomes the focused tab. The quick switcher keeps its own frecency stats.

Hosted caveat: collaborative edits do not bump a document's `updatedAt` yet, so "changed" times in
hosted workspaces reflect renames, moves and property changes, not typing.
