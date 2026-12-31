# AGENTS.md - @lydie/ui

Design system: react-aria-components + Tailwind 4, ported from v1 (`v1/packages/ui`, plus the theme
from `v1/packages/web/src/styles/tailwind.css`). Licence: MIT.

## May depend on

nothing internal. `scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Components take props only: no app state, routing, data access, SQL, filesystem or `node:*`.
- No TipTap import. Editor chrome here is presentational; `@lydie/editor` supplies the behaviour and
  the host (`@lydie/app`) wires the two together.
- One positioning approach: react-aria's own overlays. No tippy.js or floating-ui here.
- A button that shows only an icon has a tooltip: `<Button size="icon-…" aria-label>` shows its
  label by itself, a plain `<button>` goes inside `<WithTooltip label>`. The lint rule
  `lydie/icon-button-tooltip` (`scripts/lint-plugin.ts`) enforces it.
- Variants use `tailwind-variants` (`tv`); `compose()` in `components/utils.ts` replaces the cva beta's.
- Icons: MingCute (Apache-2.0, licence in `src/icons/MINGCUTE-LICENSE`), its default line style
  ("core-regular"). Add one to `src/icons/mingcute.tsx` by copying its `elements` from
  `@mingcute/icons` (`dist/styles/core-regular/<name>.js`); name it as `@mingcute/react` does
  (`settings-3` → `Settings3Regular`). Do not add an icon package. (Page icons are another
  thing: every MingCute filled icon, generated and loaded lazily, under "Icon sets" below.) Solid icons (`...Filled`,
  core-filled) only where a filled glyph is the point, e.g. a selected state. `createIcon` is
  marked `/* @__NO_SIDE_EFFECTS__ */` and the package is `"sideEffects": ["**/*.css"]`, so a bundle
  only carries the icons it uses: keep every module free of import-time effects (or list it there).
- Components avoid `??=` and `try` with `finally` or conditions in it: the React Compiler skips a
  function that has them (`apps/web/react-compiler.test.ts` lists every skip).

## Using it in an app

```css
/* the app's stylesheet: one import brings Tailwind 4, the theme, the fonts and editor-content.css */
@import "@lydie/ui/styles.css";
@import "@lydie/editor/styles.css"; /* only if the app renders the editor */
```

`styles.css` contains `@import "tailwindcss"` and `@source "../"`, so Tailwind scans this package
from its own location; the app's own files are found by Tailwind's automatic detection. Do not add
a second `@import "tailwindcss"`. Dark mode is the `.dark` class on `<html>` (the settings plugin sets it;
`apps/web/public/theme.js` sets it before the first paint). When the install root is above the Vite
root (this monorepo), allow it in `server.fs.allow` or the Inter font 403s (see `apps/web`).

## Public API (`src/index.ts`)

- **Components** (`src/components`, react-aria wrappers): Autocomplete (React Aria's: a SearchField and a ListBox after it, focus
  kept in the field while the arrow keys move a highlight through the list and Enter acts on it;
  no `filter` for results from a query) and AutocompleteItem (a row of it, laid out by the caller), Breadcrumbs/Breadcrumb, Button and LinkButton (one look,
  `buttonStyles`, also for plain elements that must look like a button: variant
  primary|secondary|ghost|destructive (primary is flat dark gray, `bg-gray-800 text-surface`,
  no gradient or shadow, pure white in dark mode; destructive is ghost with red text); size xs..xl, icon-2xs..icon-xl, text
  sizes xs 22px, sm 28px, md 30px, lg 34px, xl 42px, icon sizes icon-2xs 20 to icon-lg 36; a pill (an icon size a circle), as Linear's; a `rounded-*` class
  overrides it;
  an icon without a `size-*` class takes the size's icon size, `data-icon="inline-start|end"` on it
  tightens that side's padding; `data-current` marks the selected item of a set, such as the open
  view; Button has isPending, LinkButton navigates; a Button at an icon size shows its `aria-label`
  as a tooltip, any Button takes `tooltip` (text, or `false` for none) and `tooltipOptions`
  { placement, offset, hotkeys, delay }; `hotkeys` are key caps, one list or one list per step
  of a sequence, shown as muted text after the label ("⌘K", "Ctrl+K", "G then H"); `KeyCaps`
  draws them elsewhere),
  Calendar and RangeCalendar (a month after Notion's: the month and arrows on top, short weekday
  names, days as soft squares, the selected day solid blue-600, a range on a pale blue band between
  its ends, a dot under today; the month shown follows a value changed from outside), DateField
  (typed segment by segment in the locale's order; `withTime` adds hour and minute) and DatePicker
  (the field with a calendar button and the calendar in a Popover): all four take and give ISO text
  (`"2026-11-15"`, `"2026-11-15T09:30"`; a range `{ start, end }`), so callers never handle
  `@internationalized/date`; DateField reports a part-typed date only once it is whole, and null
  when every segment is cleared. Use these, never the browser's `type="date"` input),
  Checkbox/CheckboxGroup, ConfirmDialog (on Modal + Dialog, laid out
  16 px padding, 4 px under the title, 32 px above the buttons; controlled `request` + `onResolve(confirmed)`, type ConfirmOptions
  { message, detail?, confirmLabel?, cancelLabel?, destructive? (red button, warning tile) };
  keeps the last request rendered while it animates out; a click outside, Escape or Cancel
  cancels; the dialog takes focus and Enter confirms, so no button shows a focus ring until Tab;
  what `app.confirm` shows), ContextMenu (a menu at a point; items take an `icon` as MenuItem does, and a `submenu(close)`: content the item opens in a popover beside the menu instead of acting, React Aria's subdialog), Dialog,
  Disclosure(+Header, Panel), Field parts (Label, Description, FieldError, FieldGroup,
  Input, TextArea; every field, Select's field variant and SearchField included, has one
  input look, `fieldSurfaceClass`: `surface-depth`'s hairline border and soft
  drop on `bg-surface`, the border stronger (`gray-950/12`) with focus and a soft red halo
  (`ring-3 ring-red-500/20`) when invalid; no focus ring on text fields (Select, a button, keeps
  it for the keyboard); disabled is `opacity-50`;
  heights and radii on the Button scale: `size="md"` 30px `rounded-lg` (default), `"sm"` 28px
  `rounded-md`, on Input, TextArea, TextField, SearchField and Select, so a field lines up with
  the buttons in its row; an Input inside a FieldGroup takes `groupedInputClass`), Heading, Link, ListBox/ListBoxItem/DropdownItem/DropdownSection
  (section titles in menus and dropdowns: `sectionHeaderClass`),
  Menu/MenuItem/MenuSeparator/MenuSection (MenuItem: `icon` before the label, `danger` in red,
  `indicator="switch"` shows a checkable item's state as a switch at the end instead of a check;
  Menu `popoverClassName`; MenuSection `description`, a muted line under its title), Modal (motion: backdrop fades 150 ms, dialog
  scales from 95 % over 200 ms on `ease-out-strong`, both ways, via react-aria's isEntering/isExiting;
  `@starting-style` does not work inside react-aria's overlay; a modal still closing 1 s after it
  was closed is unmounted, since React Aria waits forever on an exit transition that was
  cancelled, and its invisible backdrop would take every click), NumberField, PickerDialog (modal search over a
  list: the command palette and quick switcher; ARIA combobox; items may carry an `icon` and
  `breadcrumbs`; `height="fixed"` keeps the list one height while typing; `onHighlight(item)` when the item
  Enter would choose changes, which the palette and quick switcher use to fetch a page ahead;
  `onBack`: Escape runs it instead of closing, for a nested page such as a command's choices), Popover
  (Select and Menu open in it; the same motion on HoverCard: fades and
  scales from 97 % at the trigger, 150 ms both ways on `ease-out-strong`),
  FloatingCard (non-modal card anchored to a rect: hover previews, inline editors; placement
  bottom/top/right, or inside (in its top right corner: a picture's toolbar), `data-placed` once positioned for gliding between anchors), HoverCard +
  `useHoverCard` (React Aria's preview trigger, hover part only: opens after a rest, stays open
  while the pointer moves onto the card, swaps at once between triggers, a press or Escape closes
  it; the rest starts only once the pointer really moves on the trigger, so a trigger that scrolls
  or shifts under a still pointer does not open one, and a key press other than a modifier puts it
  away until the pointer moves again; the trigger gets only a ref and pointer handlers, so it keeps its own role; timed apart from
  tooltips in `hover-card-state.ts`, so neither makes the other instant or closes it; `pause`/
  `resume` for controls inside the trigger that have tooltips), ProgressBar,
  RadioGroup/Radio (after shadcn's: a 16 px circle with a hairline edge, filled with
  the primary button's flat gray when selected, its dot in the button's label colour), SearchField, Select/SelectItem (`variant="field"`, the form
  control, or `"ghost"`, a ghost `sm` or `xs` Button with a chevron, for toolbars and rows of
  buttons), Switch (on, the track is the primary button's flat gray; the handle is raised,
  `surface-depth` on `bg-elevated`, but round, in both states;
  disabled is `opacity-50`, on or off),
  AdminBadge (marks what only Lydie admins see),
  Tabs/TabList/Tab/TabPanel, TextField, Toolbar, Tooltip/TooltipTrigger
  (fades and slides 4 px in and out, as in React Aria's docs; closes at once when its trigger stops
  being drawn, such as hover-only row actions, instead of jumping to the window's top left),
  WithTooltip (`label` + one plain element such as a `<button>`; a Button takes `tooltip` instead),
  react-aria triggers for plugins: DialogTrigger, MenuTrigger, SubmenuTrigger, AriaDialog, Pressable;
  and React Aria's DropZone (style the drop with `drop-target:`).
  Helpers: `focusRing`/`focusRingClass` (the one focus ring: 2 px blue-600, 2 px out),
  `focusRingInsetClass` (drawn inside, for rows and cells in clipping containers), `focusRingFor`
  (for the box of a control whose focus is on a hidden input), `composeTailwindRenderProps`,
  `compose`. `styles/index.css` draws the same ring on any focusable element that sets no outline
  of its own; a scrolling row of buttons takes `-m-1 p-1` so the ring is not clipped.
- **Layout** (`src/layout`): `useElasticPanel` + `ElasticHandle` (a panel whose edge is dragged
  with rubber-banding and springs and collapses past its minimum: the sidebar, the right panel,
  the collections page drawer; motion in `layout/elastic.ts`), `sidebarSectionTitleClass` (every sidebar section title: sentence case,
  `text-xs font-medium`, never uppercase), `sidebarItemStyles` (the `h-[30px]
rounded-lg` recipe), Separator.
- **Identity** (`src/identity`): the shape says what kind of thing it is (a person is a circle,
  a place a squircle), the drawing who it is (people get doodles, places a notebook, agents a sparkle,
  Lydie its mark in its green). Pictures load through `useImageUrl` (`image-url.ts`: the
  `ImageLoaderContext` plugin-api provides; without one, as is; `useImageUrlOrPending` is undefined
  while the URL is on its way). `Avatar` (a person: `seed` = their user id; their `image` if they have one (always pass it, lint
  rule `lydie/person-avatar`; plugins draw people with plugin-api's `PersonAvatar`, which finds it),
  else `ScribbleIcon` on a circle, blank paper while the picture loads; takes `style`), `SpaceIcon` (a workspace or teamspace:
  its `image` cut to the squircle in SVG if it has one, else `NotebookIcon`;
  workspaces are seeded by name, because a desktop folder's id in the switcher is not its
  workspace id; new cloud workspaces still get a random doodle as their `image` from the
  core, so they show that until someone changes it), **notebooks** (`identity/notebooks.ts`, no
  React; `Notebook.tsx`; `NotebookEditor.tsx`): a place's picture as a notebook that fills the
  squircle, seen a little from above: a matte cover sewn round its edge, an emblem pressed into the
  middle, a spine crease and an elastic band, the pages showing under the cover's bottom edge. A `NotebookLook` is { cover (one of `NOTEBOOK_COVERS`), band (one of
  `NOTEBOOK_BANDS`; "match" is the cover's colour, deeper), emblem (a set icon without a colour,
  `mingcute:pizza`, or null for Lydie's mark) }; `notebookLookFor(seed)` picks the cover.
  `notebookSvg(look, emblemBody?)` is one static SVG in literal colours (the same in both
  themes; a band too close to its cover in lightness is drawn deeper, and a media query on the
  picture's own size leaves the stitching and other fine lines out under 32 px and draws the
  emblem larger and deeper there, which is why `SpaceIcon` shows a saved
  notebook, `isNotebookImage(image)`, in an `<img>` and not cut to the squircle in SVG), `notebookImage(...)` the same as a `data:` URL, built once per look and kept: what is
  saved as a workspace's `image`, so every client, old ones too, shows it as any picture. The
  look is written in the SVG's `data-notebook` attribute and `parseNotebookImage(image)` reads it
  back (null for another picture). `NotebookIcon` ({ seed, look?, emblemBody?, size })
  is one `<img>` of that picture: nothing is computed or laid out per icon, and the browser draws
  each look once. `NotebookEditor` ({ seed, image, title, description, onSave(image), readOnly }:
  a workspace's picture in Settings → General) picks the cover, the band and the emblem (the mark,
  or an icon found by search in the MingCute set, its drawing baked into the saved picture), `AvatarEditor` (`AvatarEditor.tsx`: a picture at
  96 px with "Choose a doodle" and "Draw your own"; props `seed`, `image`, `shape`, `title`,
  `description`, `onSave(image)` (a rejection keeps the editor open), `readOnly`; the
  account's avatar and a workspace's picture), `BotAvatar` (an agent: an MCP client, API token or the CLI;
  `logo` if it has one, else `mark` (one of `AGENT_MARKS`, `identity/agent-marks.ts`: Claude,
  Cursor, Windsurf, Zed, Gemini, OpenCode, paths from Simple Icons, CC0; drawn in the brand's
  colour on the people's paper, `data-agent-mark`), else a hand-drawn sparkle in a pen on that paper,
  `agentScribbleFor(seed)`, one of `AGENT_SCRIBBLES` (one sparkle, or a big and a small one), so it
  reads as a machine at 16 px and never passes for a person; `behalf` puts the person it worked
  for in a cut-out at the bottom right), `LydieAvatar` (the system: the white mark on the
  brand green), `LydieMark` (the mark in `currentColor`; LoadingState spins it). `ScribbleIcon`
  (`Scribble.tsx`; the doodles and pictures without React are `scribbles.ts`, also exported as
  `@lydie/ui/scribbles` for the core): one of ten pen doodles, `SCRIBBLES`, as one wobbly stroke in one of
  `SCRIBBLE_PENS` on `SCRIBBLE_PAPER`, or with `ink="screen"` in one of `SCRIBBLE_LIGHTS` on
  `SCRIBBLE_SCREEN`; round or a squircle; `scribbleFor(seed)` picks the doodle and pen; the line
  is about 1.3 px at any size. `scribbleImage(choice, shape?)` and `drawnScribbleImage(strokes,
pen, shape?)` make a picture as an SVG `data:` URL (to save as someone's or a workspace's
  image), round unless `shape` is "squircle"; `randomScribbleImage(shape?)` is a random doodle and
  pen as such a picture; `ScribbleCanvas` draws one with the pointer (also
  takes `shape`); `scribbleOutline(shape)` is the outline's path. `cut.ts` holds the canonical
  mark, `MARK_PATH` and its two
  `MARK_PIECES`, written by the brand's build script: draw the mark from it, never regenerate it
  (an approximation lost the tips' fillets). `MARK_SHAPE` is the band's numbers, for cutting
  other outlines: `cutOutlinePieces` cuts any closed outline with the same true fillets,
  `cutEdge` is a band's edge curve, `SQUIRCLE_PATH` the 100-box squircle. `cutFor(seed)` gives
  one of eight turns and two of `CUT_COLORS` (the playground's mark-based avatars).
- **Icon sets** (`src/icon-sets/`): libraries a page icon can come from, kept as text
  `mingcute:pizza` or `mingcute:pizza:blue` (`setIcon(set, name, color?)` writes it,
  `parseSetIcon(icon)` reads it; the name is not checked, an unknown one draws nothing). One set
  so far, MingCute's filled icons (`ICON_SETS`; Apache-2.0, `src/icons/MINGCUTE-LICENSE`), in the
  doodles' colours (`ICON_COLORS` is `DOODLE_COLORS`). `src/icon-sets/mingcute/` is written by
  `bun run generate:icons` (`scripts/build-icon-sets.ts`, from the npm tarball; it runs `bun fmt`
  on its output) and committed: `names.json` (the categories in the picker's order),
  `shard-NNN.json` (the drawings, 16 icons each in that order) and `index.ts`. Nothing of it is in
  the startup bundle: `loadIconSet(set)` loads the names (one chunk, about 12 kB gzip) and builds
  `IconSetIndex` { categories, byName }, `loadSetIcon(set, name)` then the one shard that has it
  (about 4 kB gzip). `SetIcon` ({ set, name, color?, size?, className? }) draws its box at once
  and the drawing when it is here (`useSyncExternalStore` over `setIconBody`/`subscribeSetIcons`);
  `setIconMarkup(body)` is the same as SVG markup, `searchSetIcons(index, query)` searches by the
  start of a word (the name before the category), `setIconLabel("home-3")` is "Home 3". Icons
  that cannot take a colour (gradients, a fixed fill) are left out. A second set is another
  entry in `ICON_SETS` with its own generated folder.
- **Doodles as icons** (`identity/doodles.ts`, `identity/Doodle.tsx`): `DOODLES`, 64 pen doodles
  (the avatars' ten, then things a page might be about; each a `Scribble` with `keywords` for
  search), drawn without paper in the text colour or one of `DOODLE_COLORS` (by name, classes that
  follow the theme). As an icon a doodle is the text `doodle:star` or `doodle:star:blue`:
  `doodleIcon(id, color?)` writes it, `parseDoodleIcon(icon)` reads it (null for an emoji or a
  doodle we do not have). `DoodleIcon` (`doodle`, `color`, `size` in px or 1em) draws one;
  `doodleMarkup(doodle)` is the same as an SVG string for places React does not draw. Add a doodle
  to `THINGS` with the helpers there (strokes of dense points within about 28 of the centre) and
  keep the count a multiple of 8, the picker's row; never rename an id, pages keep it.
- **Emoji** (`src/emoji`): `loadEmoji()` (every emoji by group with its name and search words;
  `emoji-data.json`, its own chunk, written from emojibase-data by `bun run generate:emoji`, which
  leaves out emoji newer than 15.1) and `searchEmoji(groups, query)` (words by their start, the
  name before the search words; a pasted emoji finds itself).
- **IconPicker** (`components/IconPicker.tsx`): the content of an icon popover. Tabs "Icons" (a
  colour row, the host's `suggestedIcons`, then the set's categories), "Emoji" (the host's
  `suggested`, then every group, with buttons that jump to a group) and "Doodles" (the colour row
  and the 8 by 8 grid); it opens on the kind the icon is, else Icons. One search over all three,
  the open tab's matches first. `value`, `onPick(icon)` (the host closes), `onRecolor(icon)` (the
  current icon or doodle in another colour; stays open), `onRemove` (shows "Remove"). Only what is listed can be picked: Enter in the search takes
  the first match, never the text. Built from React Aria, nothing home-made: `Autocomplete` over a
  `SearchField` and a `ListBox layout="grid"` with `ListBoxSection`/`Header` (focus stays in the
  search while the arrow keys move through the cells as laid out; Enter picks; Escape clears the
  search, then reaches the popover), the colours a `RadioGroup`, the group jumps `Button`s. The
  list is virtualized (`Virtualizer` with `SectionedGridLayout`, `components/sectioned-grid-layout.ts`:
  React Aria's GridLayout has no sections), so the emoji tab mounts a few rows, not 2,000 cells.
  Never give a React Aria field an `onKeyDown` that does not call `e.continuePropagation()`: its
  handler stops every key it gets, Escape included (the bug that kept this picker open).
- **PickerTab** (`components/PickerTab.tsx`): the small tab at the top of a picker's popover (the
  icon picker's), in `TabList`.
- **QrCode** (`src/components/QrCode.tsx`): `value`, `label`, `size`; an `<img>` of an SVG built
  with `uqr`, dark on white in both themes.
- **PdfViewer** (`src/components/PdfViewer.tsx`, `src/components/pdf/`): `data` (bytes; copied,
  pdf.js hands its input to the worker), `label`, `initialPage?`, `height?` (the scrolling box,
  `data-pdf-scroller`, in pixels; without it the box fits the pages up to 640 px; both are inline
  styles, so React puts back what a drag of the box changed). pdf.js (`pdfjs-dist`) loads on
  first use (`loadPdfJs`, about 1.7 MB with the worker, its own chunks); the worker is a build file
  (`?url`, declared in `pdf/asset-url.d.ts`), so `worker-src 'self'` covers it and pdf.js 6 needs
  no eval. Pages are stacked in a box of at most 640 px, each drawn to a canvas when within 600 px
  of the viewport and again when the box changes width (`renderScale`, capped at 4×); a page that
  leaves that range gives its canvas's pixels back (width 0, its room kept), so a long PDF holds
  only the pages near the viewport. `initialPage` is applied once per document and page, not again
  on a resize. A page counter
  shows for more than one page. No text layer yet (LYD-474, highlights). The embed's fragment is Obsidian's:
  `pageFromFragment` reads `#page=N`, `heightFromFragment` `#height=N`, joined by `&`
  (`page=3&height=400`), and `withPdfHeight(fragment, height | null)` writes the height, keeping
  the rest as written (null when nothing is left). Test ids: `pdf-viewer` (`data-pages`), `pdf-page` (`data-page`,
  `data-drawn` once drawn).
- **Settings** (`src/layout/Settings.tsx`): SettingsSections, SettingsSection, SettingsCard,
  SettingsRow, SettingsCardHeader, SettingsCardBlock, SettingsCardEmpty, SettingsListItem (whole
  item is one button with `onPress`; `meta` facts on one line (more with `wrap`), a `note` under them that wraps), SettingsDetailsPanel (non-modal, right of the settings
  content; registers with `SettingsEscapeContext`/`createEscapeStack` so Escape closes it first),
  SettingsDetailsList, useSettingsSave + SettingsSaveStatus, SettingsTextInput (saves on blur or
  Enter, Escape reverts). `Modal` has a `size="screen"` for the settings window, which stays
  below the window's buttons (`--window-buttons-height`, set by the host on `<html>`). Section titles
  sit on the page's text edge and boxes bleed into the gutter by their padding plus border
  (`settingsBoxBleedClass`, on SettingsCard; add it to other boxes in a section).
- **Illustrations** (`src/illustrations/`): isometric line drawings for empty states, one per state
  (TrashIllustration, SearchIllustration, NoResultsIllustration, NoDocumentIllustration,
  VersionsIllustration, NoHeadingsIllustration, BacklinksIllustration, SyncIllustration,
  BoardIllustration, NoAccessIllustration, NotFoundIllustration, FirstDocumentIllustration,
  TemplatesIllustration; FolderWorkspaceIllustration and CloudWorkspaceIllustration, the desktop
  start screen's two ways (a folder and a page, a cloud behind a page)). `views.tsx`: one per collection view type (TableViewIllustration,
  BoardViewIllustration, ListViewIllustration, CalendarViewIllustration, ChartViewIllustration), one or two plain objects each in the shape of the view, for the "New view" menu.
  `size` is `md` on a page, `sm` in a side panel, `xs` beside a label in a menu (36 px, its
  strokes at 60 %: they are in screen pixels, so the kit's pieces scale them through `useLine`,
  and a drawing's own `strokeWidth` should too); `className` overrides
  (tailwind-merge). Solid objects in ink on paper, grey thickness, dashed outlines for what is
  missing; every tone is mixed from `surface` and the gray ramp, so dark mode follows. `kit.tsx`
  draws flat shapes on three planes given thickness (`Solid`, `Dashed`, `Rise`, `Enter`); the
  entrances use `motion` through `LazyMotion` + `m`, with `domAnimation` loaded on first use
  (`motion-features.ts`: about 14 kB gzip at startup instead of 31 kB), and keep only the fade
  under reduced motion. Tests that render one set `MotionGlobalConfig.skipAnimations` in
  their setup: happy-dom leaves a cancelled animation's rejection unhandled. Every drawing is in
  the dev playground's "Empty states" (`apps/web`).
- **SidebarNotice** (`src/layout/SidebarNotice.tsx`): a small card at the bottom of the sidebar
  (title, a line or two, at most two actions, dismiss), for what should not take room in the
  content: the beta notice, the account plugin's local notice, the chats plugin's offer.
  **SidebarNoticeStack** holds them as one stack (CSS only): the first child that renders
  something is the card, the next two are edges behind it without their content, and dismissing
  the card brings the next forward.
- **UI states** (`src/layout/States.tsx`): EmptyState (`illustration` above the title, or a
  small `icon`), LoadingState (hidden for its first 150 ms too, `animate-appear`; its indicator is
  `identity/RollingMark.tsx`, "Roll" from the logo brainstorm: the mark as a ball cut by a slab,
  rolling forward along the band once in 2.6 s, painted per pixel on a canvas in `currentColor`;
  the resting mark under reduced motion), Skeleton (one bar, sized by
  `className`; `animate-skeleton` keeps it hidden for 150 ms, so quick loads show nothing, then
  fades in and pulses; prefer a skeleton in the shape of the content over LoadingState where the
  layout is known), ErrorState, StatusBanner
  (info/offline/syncing/conflict/warning/error; `variant="bar"` across the top of a view,
  `"card"` boxed inside content), SyncIndicator (local-only, signed-out,
  auth-expired, offline, connecting, syncing, synced, error; pending/conflict/rejected counts;
  `compact`: an `icon-xs`-sized icon, a computer for local-only and a cloud otherwise, with the
  state's dot unless all is well, the label in a tooltip; the sidebar footer's).
- **Timeline** (`src/layout/Timeline.tsx`): `Timeline` (an `<ol>`) of `TimelineEvent` { icon (an
  `Avatar` size 20 or an icon, in a 20 px column joined to the next event by a hairline), actor?,
  action (muted after the actor), timestamp (ISO; at the right in `timeFormat` "relative" | "time"
  | "date", the full date in a tooltip), details?, now? }; `formatTimelineTime`,
  `formatTimelineDate`. The settings plugin's Activity page uses it.
- **Editor chrome** (`src/editor`, props only): EditorBubbleToolbar (v1's dark selection bar),
  BlockTypeSelect, CommandList (the `/` and `[[` menus),
  CodeBlockToolbar (a code block's corner: the searchable language picker, or the language as a
  label when not `isEditable`, and a copy button that says "Copied"; fills `@lydie/editor`'s
  `renderCodeBlockToolbar`, and the web app's share pages draw it over their code blocks), DragHandleGrip (`label` shows e.g. "H2" in place of the grip until the
  handle is hovered), AddBlockGlyph (the `+` beside it; fills `@lydie/editor`'s
  `addBlockButton`; both are 24 px squares that take a ghost button's tint on hover), BlockHandleHint (their tooltips, Notion's "**Drag** to move" lines; fills
  `renderHandleHint`), TableHandleMenu (the grip pill on a table's row or column and its Menu,
  sections split by separators; fills `@lydie/editor`'s `renderTableHandle`; type
  TableHandleMenuAction), BlockHandleMenu (the block handle's menu, anchored to its `trigger`:
  "Turn into" as a submenu with the current kind checked, then the actions with their shortcuts
  (formatted by the host), a destructive one after a separator; an image's `align` items as an
  "Align" submenu; fills `@lydie/editor`'s
  `renderBlockMenu`; types BlockHandleMenuItem/Action); types EditorToolbarAction/Item, BlockTypeOption,
  CommandListItem.
- **Icons**: the document icons, 16 px SVGs in the weight of the MingCute icons (1.25 stroke, no
  fill, gray-950 at 60 %, so they follow the theme): DocumentThumbnailIcon (a page with a
  folded corner and two lines; `showFoldDecoration`: a page with sub-pages, a shorter page with
  another behind it, up and to the right; `size="lg"` is 20 px) and CollectionItemIcon (a
  collection: a small table, a header row over two columns). `DocIcon` in plugin-api picks
  between them.
  CollapseArrow: v1's filled caret (the tree's and the properties panel's expand/collapse).
  Plus ~100 vendored MingCute icons (`src/icons/mingcute.tsx`,
  `AddRegular`, `FileRegular`, `Search2Regular`, `Heading1Regular`, …; types `Icon`, `IconProps`).
  Brand marks, filled in `currentColor` at 1em: `GitHubIcon` and `WordPressIcon` (connected folders), `NotionIcon`,
  `EvernoteIcon` and `MarkdownIcon` (the importers; paths from Simple Icons, CC0). `GoogleIcon` keeps Google's
  colours ("Continue with Google"). "Continue with Apple" is a whole button, `AppleButton`, since Apple
  decides its look. Forms use both through `ProviderButtons`, which keeps Apple's place until the
  server has said whether it offers it, and moves nothing once the person has begun.
  The drag grip is `DotsVerticalRegular` turned 90°. `@lydie/editor`'s callout inlines MingCute's
  "information" and "right" paths (it cannot import this package).
- **Motion** (`src/motion.ts`): motion is reduced when the system asks for it or the person does
  (Settings → General, `data-reduce-motion` on `<html>`). CSS animations and transitions stop by
  themselves (`styles/index.css`), and `motion-reduce:`/`motion-safe:` follow both. Motion from
  JavaScript (`element.animate`, `requestAnimationFrame`, `motion`) asks `prefersReducedMotion()` or
  `useReducedMotion()`, and a gliding scroll takes `behavior: smoothScroll()`; never the media query
  alone or `motion/react`'s hook, which miss the setting.
- **Growing textareas**: a textarea that grows with its text takes `[field-sizing:content]` (with a
  `max-h-*` and `overflow-y-auto` where it should stop), never a script that measures its height.
- **State** (`src/state.ts`): `useAsyncAction(fn)` → `{ run, pending, error, reset }`: `run`
  resolves `undefined` without calling `fn` while a run is pending (two calls in one tick
  included) or when it fails, records the error, calls the latest `fn` and sets no state after
  unmount. `useInlineEdit({ value, commit })` →
  `{ editing, draft, setDraft, start, finish, cancel }`: `start(initial?)` opens an edit, `finish` commits at most once per edit (Enter then blur, or a blur as the
  field unmounts), skips a draft equal to `value` and returns `commit`'s promise; after `cancel`
  it does nothing.
- **CSS**: `@lydie/ui/styles.css` (theme tokens: neutral oklch grays, `surface` and `elevated`,
  Inter Variable, 14 px `--text-sm`, shadows surface/control/container/popover/document-icon/depth (`shadow-control` is `shadow-surface` with the stronger `--control-ring` hairline in dark mode, for checkboxes), colour `paper`; checkbox
  animation; `icon-muted` utility; `surface-depth` utility (a hairline `--depth-border`,
  `bg-clip-padding` and the layered `shadow-depth`; dark values in `dark.css`; `--depth-shine` is
  a top edge catching the light, brighter than the hairline in dark mode only), used by secondary
  buttons (`bg-elevated`, `hover:border-gray-950/12`) and the shell's cards; `scroll-fade.css`,
  shadcn's scroll-fade utilities, vendored (MIT): `scroll-fade` / `scroll-fade-x` on the element
  that scrolls fades an edge only while there is more that way (default depth min(8%, 24px), set in `index.css`), `scroll-fade-b` the bottom only
  (menus and dropdowns, whose section titles stick to the top), `scroll-fade-<n>` the depth; it is
  a mask, so backgrounds, borders and shadows go on a wrapper (the sidebar trees and favorites,
  the settings navigation, the palette, menus, view tabs); `editor-content.css`, the document typography (after Linear's: body text
  in gray-900 (gray-950, the headings' white, in dark mode), in a text column `--page-text-width` wide (688px at the default size; the page title, embeds and
  collection views line up on it) with 1rem gutters; the text size `--editor-font-size` scales the whole document as a page zoom would: its sizes and spacing are in
  `--doc-rem` (the document's 1rem, on `:root` and `.editor-content`), and the column is 43 of them (the line width setting sets other multiples, or 100%);
  the font setting (`data-editor-font` on `<html>`: `serif`, Source Serif 4, or `mono`, IBM Plex Mono, both self-hosted in `index.css`) sets `--editor-font` for the text, headings and page title, code keeps `--font-mono`;
  gutters and editor chrome stay in rem, and node views use `em` for what should follow; semibold headings and bold, markers as strong as the text and inside the text column,
  images on the left of their column, centred or on the right by `data-align` (on the editor's
  `[data-image-frame]`, on a share page's `<img>`), links as Notion's: the text's colour (a web link's a step lighter, a page link's in medium weight) over a thin grey underline, except inside embeds, inline code as a bordered chip; proportional
  figures, since Inter's tabular ones widen hyphens and commas), including v2 node types, tables (a rounded card: `separate` borders, hairline rules, tinted header row, the
  text column wide; cells wrap, and a table that still does not fit scrolls sideways inside the
  column, clipped at its edges) with their hover "+" bars, collection embeds
  (`[data-embed-bare]`, across the editor's whole width when they are a block of the page; their
  parts start at the text column, `--embed-start`: `[data-embed-inset]`, and `[data-embed-column]`
  (title, bar of views), which is also capped at the text column (`--editor-text-width`, none on
  full-width pages); a part without either, a table, spans the width), selected blocks (`.lydie-block-selected`: Notion's blue tint, 6 px wider than the text, a list item's over its marker too) and the area drawn to select them (`.lydie-marquee`), and block dragging (the blue drop line gliding between gaps, the dimmed source, the
  lifted preview card), typeset math (`[data-math-view]`, source only while `[data-editing]`) and
  to-do checkboxes drawn as CheckboxMark (`[data-checkbox-mark]`, from the editor's input
  `:checked`; keep it in step with `boxStyles` in `Checkbox.tsx`); `dark.css`, the dark theme).

## Colours and dark mode

Floating surfaces take their edge from one of two shadows: `shadow-popover`
(`shadow-md ring-1 ring-border`) for popovers, menus, hover cards and suggestion lists, and
`shadow-dialog` (`shadow-lg`, same ring) for modals. The 1 px hairline is part of the shadow: do not
add `ring` or a border beside them. The one exception is `shadow-lift`, a drop shadow with no
hairline, for a value lifted out of its place to be edited (`EditorPopover` in plugin-api: table
cells and properties).

Raised things on a page take `surface-depth`: a hairline border and a layered drop, with no rim (of
the shell, only the active tab's top edge catches the light, `--depth-shine`). `shadow-dialog` and
the editor's callouts carry a rim, their top edge catching the light (`--depth-rim`, strongest in
dark mode); popovers and menus (`shadow-popover`) do not. A focused or hovered menu item is
`bg-gray-950/6` (`dropdownItemStyles`), an overlay, so it shows on `elevated` in both themes. Raised controls (secondary buttons, the switch handle) add `surface-sheen`, their face
lit from above (dark mode only); cards do not, as a page would show the band.

Write light-mode classes only; `dark.css` makes the colours follow the theme. Under `.dark` the
gray ramp is mirrored, `surface`/`elevated` turn dark, and each colour's 50-300 become tints and
700-950 take the light end's values (400-600 are unchanged), so `bg-blue-50 text-blue-700` keeps
working. So:

- Backgrounds: `bg-surface` for pages, cards and inputs (never `bg-white`); `bg-elevated` for
  popovers, menus, dialogs, toasts and floating cards; `bg-canvas` for the window behind the
  content cards (the shell, standalone pages): the avatars' warm paper, `#0b0b0b` in dark mode, darker
  than the cards (`surface`, `#101010`), with `elevated` lighter again.
  `apps/web/public/boot-shell.js` and the desktop window's `backgroundColor` repeat it.
- Neutral overlays, borders and rings: `gray-950/N` (e.g. `hover:bg-gray-950/5`), never `black/N`.
- Text on a solid dark-gray chip or button: `text-surface`, not `text-white`.
- Solid colour fills and their hover stay within 400-600, which do not change
  (`bg-blue-600 hover:bg-blue-500`). A 700+ hover would turn light in dark mode.
- `white` and `black` are literal and do not change: keep them for text on coloured buttons
  (`bg-blue-600 text-white`) and for deliberately dark UI (tooltip, bubble toolbar, backdrop).
- Do not add `dark:` variants for theme colours (they would flip twice). `dark:` is only for
  literal colours, e.g. the modal backdrop's `dark:bg-black/50`. Put `dark` on an element for a
  dark island (the bubble toolbar).
- Hex colours, `rgb()` and `zinc`/`slate`/`neutral` do not follow the theme; use the tokens. The
  one exception is `CUT_COLORS`: an avatar is a picture and keeps its colours in both themes (its
  cuts show the surface, its tile is a translucent `color-mix`).
- Edges of floating things (toasts, popovers, menus, cards): `ring ring-gray-950/10`, never
  `border`, with a Tailwind shadow (`shadow-xl` for toasts). A ring sits outside the box like the
  shadow does, so the two read as one edge.

## Not ported from v1, or removed since

Removed as not needed by a writing app yet (bring back from v1 when a feature needs them): the colour
components (ColorArea, ColorField, ColorPicker, ColorSlider, ColorSwatch, ColorSwatchPicker,
ColorThumb, ColorWheel), DateRangePicker and TimeField (Calendar, RangeCalendar, DateField and DatePicker
are back since Nov 2026, with an ISO text API), Slider, Meter, CircularProgress, the data Table,
GrainyGradientBackground with its CSS, and the `COLORS` palette.

Removed on 2026-11-13 because the app shell and its virtualised tree replace them or nothing uses
them: SidebarShell, Drawer, GridList, Tree (react-aria's, not virtualised), ToggleButton,
ToggleButtonGroup, Eyebrow, SectionHeader, DocumentIcon. (v1's CollapseArrow is back, as the
filled caret of the document tree and the properties panel.)

Removed in Dec 2026 because only the dev playground used them: AlertDialog (ConfirmDialog is the
app's), ComboBox, TagGroup, DisclosureGroup, TabPanels, SelectSection, CollaborationCaret (the
editor draws Tiptap's), EditorToolbar, LinkField, MarkIllustration and Popover's arrow.

Collections (CollectionItemIcon, MetadataTabsShell), the marketing ShowcaseSidebar, the
`.editor-content-sm` variant (only used by AI chat previews) and the template-field placeholder
styles. `motion` (used for one button spinner, now CSS) and `@fluentui/react-icons` are gone.

Replaced on 2026-11-13 by MingCute: v1's Fluent icons and its hand-drawn editor icons (H1Icon…
BlockquoteIcon, now `Heading1Regular`, `BoldRegular`, `QuoteLeftRegular`, …).

## Tests

`bun test`. `test/setup.ts` (preloaded via `bunfig.toml`) registers happy-dom globally.
`src/ui.test.tsx`: Button variants and spinner, `compose`, CommandList, bubble toolbar.
