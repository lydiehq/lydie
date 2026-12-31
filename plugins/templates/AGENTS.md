# AGENTS.md - @lydie/plugin-templates

Built-in plugin: adds a workspace template (`TEMPLATES` in `@lydie/contract`, LYD-502) to a
workspace, from an "Open in Lydie" link or the command menu.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Adding is the `template.install` operation (`install.ts`): never write pages here.
- The template's pages (`@lydie/plugin-api/templates`) are loaded only when the dialog shows one.

## What it does

- Overlay `templates.install` (`InstallDialog.tsx`, props `{ slug }`) with a URL:
  `template/<slug>` below the app's base and a hosted workspace's prefix, so
  `https://app.lydie.co/template/reading-list` opens it (the web shell opens the workspace used
  last for such a URL; see `apps/web/AGENTS.md`). It shows the template's icon, title,
  description and what it adds (`contentsOf`), and where it goes: this workspace, or another of
  this device's or the account's, and in this one under a page or at the top of a teamspace (`PagePicker`; the
  top level unless something else is chosen). Add runs `template.install` there (one undo step)
  and opens the page. An unknown slug says so.
- Another workspace, or a sign-in, reloads the window: the request is kept in the plugin's storage
  (`pending.ts`, `PENDING_MS` 30 min). On activation, and when the account signs in without a
  reload, a request for this workspace (`target`) is added at once, one for another workspace is
  left for that one's window, and one waiting for a sign-in opens the dialog once signed in or is
  forgotten if the window is still signed out (`resumeOf`). Cancel forgets it.
- Signed out (web): "Sign in or create an account" opens `account.signIn`; the dialog comes back
  once signed in.
- Commands "Add template: <title>", one per template. The desktop app runs them for `lydie://template/<slug>`
  (`apps/desktop/src/main/deep-link.ts`), so keep their ids (`templates.add.<slug>`).

## Tests

`bun test`: `pending.test.ts`.

## Not yet

- A place inside another workspace: that window adds the template at its top level.
