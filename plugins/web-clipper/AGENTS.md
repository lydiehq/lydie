# AGENTS.md - @lydie/plugin-web-clipper

Built-in plugin: the web clipper's settings in the app, Settings → Integrations → Web clipper.
Which collection each kind of clip lands in (`DatabaseConfig.clips`, applied by `inbox.capture`)
and where its fields go. The extension itself is `apps/clipper`.

Not out yet: the web app starts it only for a Lydie admin (`AccountUser.admin`) and in the
end-to-end builds (`pluginsFor` in `apps/web/src/plugins.ts`), as the clipper itself is in alpha.
For everyone else it is not started and not listed in Settings → Plugins.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## What it does

- The page (`ClipperSettingsPage.tsx`, page id `web-clipper`): a row per type with a select of where it lands: the inbox, a collection, or
  "New collection" (named after the type, a property per field). One collection takes a type:
  choosing it takes the type from the others in the same transaction. The inbox's own collection
  is not listed beside "Inbox".
- Under a type that goes to a collection: how many of its fields fill a property, and "Match
  fields", which lists them, each a chip with a menu ("Match by name", a property, "Leave out"),
  and "Add N properties" for the fields that stay on the page. Every change is one undo step.
- `clips-model.ts` (pure, tested): which collection has a type (the oldest that takes it, as in
  the runtime), what changes when a type is sent elsewhere, the summary, the chips, the fields
  without a property.

## Tests

`bun test`: `clips-model.test.ts`, `ClipperSettingsPage.test.tsx` (a fake backend; by role and
label).
