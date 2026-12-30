# AGENTS.md - @lydie/plugin-page-decor

Built-in plugin: page icons and covers.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

- Stored as frontmatter properties so files stay portable (keys in the plugin API: `PAGE_ICON_KEY` "icon", `PAGE_COVER_KEY` "cover", `PAGE_COVER_POSITION_KEY` "cover-position" 0–100). Set with `doc.setProperties` (undoable).
- A `documents` slot "top" (above the title): the icon (click: the design system's `IconPicker`: MingCute's filled icons in a colour, `SUGGESTED_ICONS` first, then any emoji (`SUGGESTED` first), then the doodles, found by one search; kept as `icon: mingcute:pizza:blue` or `icon: doodle:star:blue`; picking another colour recolours the current icon or doodle without closing; Remove) and the cover (on hover, and while its picker is open there: Change cover, and Reposition for an image: drag, then Save position or Cancel). UI text says "color", not "colour".
- "Add icon" and "Add cover" (whichever is missing) are a row of buttons above the title, hidden until the pointer is on the cover, the title (`data-page-title`, set by the doc view; a `:has()` sibling selector on the slot's root) or anywhere between them across the page, as in Notion. That room is the doc view's, so the slot reaches over it (`page-decor-reach`, as tall as the doc view's padding and the title's margin: change them together); without it the pointer lost the buttons on its way to them. They hide 200 ms after the pointer has gone, and show at once; on a touch screen (`pointer-coarse:`), while the title has focus. The cover's own buttons always show on a touch screen. The row lies in the room the title already has above it (negative margin, shifted down), or above the icon when there is one (the icon sits 16 px above the title, with or without a cover), so it adds no height. A collection's own page has only 12 px above its title (its views get the window), so there, without an icon, the row sits at the right end of the title's line (`ml-auto`, shifted down onto it). It stays shown while one of its pickers is open (`picking || covering`): keep that when adding a picker.
- "Set page icon" and "Set page cover" in the palette open their choices there, as a page of the palette (`CommandDef.choices`: `iconChoices`, `coverChoices`), and the chosen one is written at once (`setFromPalette`). Icons: `SUGGESTED_ICONS` (in the colour of the page's icon or doodle) and the suggested emoji, the doodles too when the page has one; for a search the first 50 matching icons, the first 50 matching emoji and the matching doodles; the kind the page has now goes first. Covers: the colours and gradients, and three that open the page's picker at the tab they need (`PICKER_CHOICES`): "Any color…" (the system's colour picker is there), "Upload an image…" and "Link to an image…". The current one has a check. Run without a choice (a keybinding), the commands open the pickers on the page (`openPicker`); the page opens first when it is not on screen. "Icon" is in the menu of a document in a list (the sidebar's rows, Home, a collection's rows), a `documentMenu` item whose `submenu` is the same `IconPicker` beside the menu (`IconMenu`): a pick or Remove closes the menu, a colour recolours and keeps it open. It has the command's id, so the palette lists it once. The editor view opens the same `submenu` from the icon of the selected tab (`TabIcon.tsx` there). Neither is in the page's ••• menu, on purpose: the page has its own buttons.
- The cover picker (`CoverPicker.tsx`), one popover that opens at the "Add cover" row or on the cover, with three tabs and Remove:
  - Gallery: `COVER_COLORS` (stored as the name, `cover: blue`), "Any color" in the place their last row leaves free (keep their number one less than a multiple of six; it opens the system's colour picker and stores a hex, `cover: "#3b82f6"`, written once that closes; meanwhile the cover follows it live, `preview` in `PageDecor`, which stays until the write lands and is dropped when the popover closes), and `COVER_GRADIENTS` (`cover: gradient:dusk`). Picking keeps the popover open (one undo step per pick); Escape or a press outside closes it.
  - Upload (`cover-image.ts`): an image dropped or chosen becomes an attachment of the page, under a name no other attachment has (a cover is found by file name), and the cover. Only what browsers draw (no HEIC), and what the workspace takes (no SVG in a cloud workspace).
  - Link: an https URL (assumed without a scheme), taken only once it has loaded as an image here. The image is not copied.
- A cover is a colour or gradient when `coverFillOf(cover)` says so: a palette name (the same in both themes), a hex (`cover: "#e8d5c4"`) or `gradient:<name>`. Anything else is an image.
- The cover carries `data-page-cover` and `data-cover-tone` ("light" | "dark"): how light it is
  under the doc view's top bar (its top 36 px), which then lies over it with ink to match. A colour
  (or the placeholder) by its computed background, an image by the strip it shows there at its
  `cover-position`, both averaged in a small canvas (relative luminance over 0.42 is light); left
  out when it cannot be read (an image from another origin: a link, an attachment the server
  sends), where the ink is white and the image is darkened under the bar. A gradient counts as its
  `color` for the tone, and has no `data-cover-color`: the doc view gives the tab the gradient
  itself (its computed `background-image`), as it gives it a colour.
- The cover is 210 px tall; on a cover the icon sits across its bottom edge, half on it (the edge
  through the middle of the icon's 60 px box: 58 px up; change the two together). The icon, its
  room above the title and the title follow the text size (in `--doc-rem`, 16px at the default);
  the cover and the buttons do not. The
  colour behind it when the page is pulled past the top is the doc view's (`useCoverBar`).
- The icon row follows the page's width (`pageColumnClass(pageFullWidthOf(properties))`), so it
  lines up with the title on full-width pages; the cover always spans the view.
- The icon shows wherever `DocIcon`/`PageIcon` from the plugin API are used: tabs, quick switcher, link previews and embeds.
