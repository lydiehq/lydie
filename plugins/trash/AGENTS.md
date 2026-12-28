# AGENTS.md - @lydie/plugin-trash

Built-in plugin: the trash.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

The view is the shared screen `trash` (`@lydie/plugin-api/screens`, `useScreen`): what it shows, asks and refuses is decided by
its driver in `@lydie/contract/screens`, for the phones too. Change it there, with its recordings; here is only how it is drawn.
The web's own: it follows the live `trash.list`, writes dates with the time, and opens a page it restored. Sidebar link and
command `trash.open`.
