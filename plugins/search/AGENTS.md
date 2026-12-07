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

A "search" view tab: full-text search (`doc.search`, deferred input, state in the tab). An
`Autocomplete` over the results: the arrow keys move through them from the search field and Enter
opens the highlighted one (the first after typing). Each result is a link (`pageLinkProps`), so
clicks and modified clicks open as they do on any page link, and previews on hover
(`useHoverPreview`). It asks for
matches inside files too (`files: true`): such a hit shows the file's name, the page (of a PDF) and the
document it belongs to, and opens the file at that page (`filePath`).
