# AGENTS.md - @lydie/plugin-reminders

Built-in plugin: the list of reminders, and the nudge when one comes due.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

A reminder is a `lydie:remind/` link in a page (`@lydie/contract`'s `reminder.ts`; typed with `@remind` in the mentions plugin, changed in place through the links plugin's menu). This plugin shows the rows derived from them.

- `view:reminders` with a live `reminder.list`: Due (at or before now, in red) and Upcoming. A row opens its page (at the block, when it has an id). Done is `reminder.dismiss`. Snooze (`SNOOZES`) rewrites the time in the page with `doc.updateBody` edits (`snoozeEdits`: every link with that target, who it is for kept), so the reminder comes back as a new one at the new time.
- `useReminders` moves its "now" when the next reminder comes due (one timer, no ticking).
- Sidebar link with the number due, command `reminders.open` (G R).
- `Notifier` (a layer that draws nothing): when a reminder comes due while the window is open, a toast that stays until dismissed, with Open, and a system notification where the person allowed them (the view offers "Turn on notifications" while the browser has not been asked). What was already due when the window opened is not announced. A hosted workspace also sends mail from the core.
- Tests: `reminders.test.ts`; e2e in `apps/web/e2e/reminders.e2e.ts` (`bun run test:e2e:reminders`).
