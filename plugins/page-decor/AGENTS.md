# AGENTS.md - @lydie/plugin-page-decor

Built-in plugin: page icons.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

- Stored as frontmatter properties so files stay portable (`PAGE_ICON_KEY` "icon" in the plugin API). Set with `doc.setProperties` (undoable).
- A `documents` slot "top" (above the title): the icon (click: the design system's `IconPicker`: MingCute's filled icons in a colour, `SUGGESTED_ICONS` first, then any emoji (`SUGGESTED` first), then the doodles, found by one search; kept as `icon: mingcute:pizza:blue` or `icon: doodle:star:blue`; picking another colour recolours the current icon or doodle without closing; Remove). UI text says "color", not "colour".
- "Add icon" (while there is none) is a button above the title, hidden until the pointer is on the title (`data-page-title`, set by the doc view; a `:has()` sibling selector on the slot's root) or anywhere between them across the page, as in Notion. That room is the doc view's, so the slot reaches over it (`page-decor-reach`, as tall as the doc view's padding and the title's margin: change them together); without it the pointer lost the buttons on its way to them. They hide 200 ms after the pointer has gone, and show at once; on a touch screen (`pointer-coarse:`), while the title has focus. The row lies in the room the title already has above it (negative margin, shifted down), or above the icon when there is one (the icon sits 16 px above the title), so it adds no height. A collection's own page has only 12 px above its title (its views get the window), so there, without an icon, the row sits at the right end of the title's line (`ml-auto`, shifted down onto it). It stays shown while its picker is open (`picking`).
- "Set page icon" in the palette opens its choices there, as a page of the palette (`CommandDef.choices`: `iconChoices`), and the chosen one is written at once (`setFromPalette`). Icons: `SUGGESTED_ICONS` (in the colour of the page's icon or doodle) and the suggested emoji, the doodles too when the page has one; for a search the first 50 matching icons, the first 50 matching emoji and the matching doodles; the kind the page has now goes first. The current one has a check. Run without a choice (a keybinding), the command opens the picker on the page (`openPicker`); the page opens first when it is not on screen. "Icon" is in the menu of a document in a list (the sidebar's rows, Home, a collection's rows), a `documentMenu` item whose `submenu` is the same `IconPicker` beside the menu (`IconMenu`): a pick or Remove closes the menu, a colour recolours and keeps it open. It has the command's id, so the palette lists it once. The editor view opens the same `submenu` from the icon of the selected tab (`TabIcon.tsx` there). Neither is in the page's ••• menu, on purpose: the page has its own buttons.
- Pages can still have a `cover` and `cover-position` in their frontmatter, from when there were covers
  and from imports. They are kept and not shown (`PAGE_OPTION_KEYS`), and publishing still reads `cover`.
- The icon, its room above the title and the title follow the text size (in `--doc-rem`, 16px at the
  default); the button does not.
- The icon row follows the page's width (`pageColumnClass(pageFullWidthOf(properties))`), so it
  lines up with the title on full-width pages.
- The icon shows wherever `DocIcon`/`PageIcon` from the plugin API are used: tabs, quick switcher, link previews and embeds.
