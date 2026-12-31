# AGENTS.md - @lydie/plugin-changelog

Built-in plugin: what's new in Lydie, and the changelog's entries.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- `src/entries/` is plain data with no imports outside it but `../types.ts`: lydie.co/changelog
  reads it through the `./entries` export, so it must not pull in React or the plugin API.
- One file per entry, `src/entries/<yyyy-mm-dd>-<slug>.ts`, listed in `src/entries/index.ts`.
  Text is plain, with `code` spans in backticks and nothing else. Links are full URLs.
- An entry may have one `image`: a finished picture, `images/<entry id>.webp`, imported by the entry,
  with its size in pixels and `alt` text that says what it shows. It is bundled (the app works
  offline) and loaded when it is scrolled to. `src` is a URL here and an object in Astro
  (`images.d.ts`), so read it with `imageUrl`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

A "?" status item that starts the sidebar footer's row (`align: "left"`, before the sync state):
a popover with the latest three entries on a short timeline, each opening its entry, and "See all
changes". A blue dot shows while the newest entry is newer than the one this device saw last
(`seen` in its device storage, `seen.ts`, unit-tested); opening the popover or the page
marks it seen. `view:/changelog` (and `/changelog/:id`, scrolled to that entry) shows every entry
down a timeline. Command `changelog.open` ("What's new").

New versions (permission "device", for `app.updater`; nothing where it is absent: the browser,
development builds): the "?" becomes a pill, "Restart to update" once an update is downloaded,
"Update available" (keeping the "?" icon) when the build cannot install it itself (an unsigned
macOS build, `installable: false`). The pill opens the same popover, which then starts with a row
for the version: "Restart" (`restartToUpdate`) or "Download", a link to the release page. An
update the build can install shows nothing until it is downloaded. `update-offer.ts`
(unit-tested) turns the updater's state into the offer and keeps it while a later background
check runs or fails, so the pill does not blink every few hours.

Command `changelog.update` ("Check for updates"; "Restart to update" in the palette once an update
is downloaded, which it then does). Otherwise it checks, downloads what it finds and says how it
went in a toast: ready with a "Restart" button, up to date, the release to download for a build
that cannot install it, or the error (`update-command.ts`, unit-tested).
