# AGENTS.md - @lydie/plugin-search

Built-in plugin: full-text search view.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

A "search" view tab: the shared screen `search` (`@lydie/plugin-api/screens`), whose driver decides what is found, in which
order, what is said meanwhile and when a page can be made of the words. The text is kept in the tab's state. Before a word:
the pages opened on this device (Home keeps them in `storage.shared`) and those changed lately. In a cloud workspace the server
searches the texts that are not here (`account.callContract`, so the plugin asks for "account").

An `Autocomplete` over the results: the arrow keys move through them from the search field and Enter opens the highlighted one.
Each result is a link: a plain click is the action `openPage`, a modified one opens as on any page link (`pageLinkProps`), and
hovering previews (`useHoverPreview`). The quick switcher and the palette search on their own.
