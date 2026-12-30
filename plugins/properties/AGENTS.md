# AGENTS.md - @lydie/plugin-properties

Built-in plugin: typed properties (frontmatter) under a page's title, collapsible.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API; every change is an operation (undoable). A change that takes
  several operations is one `backend.transaction` (one undo step).
- The value editors are the shared ones in `@lydie/plugin-api/databases` (`PropertyEditor`,
  `PropertyValueView`), also used by the collection table.
- User-facing words: "collection", "page", "properties". Never show "database" or "row" (the code
  and operations keep their `database.*` names).
- Select elements in tests by role, label or test id.

## The decision this plugin implements

**Shared properties belong to collections; a page outside one has its own frontmatter keys.** A
collection (a `database` in the code) is a page whose sub-pages share properties and views. It is
made as a collection ("New collection", the slash item, a CSV import) and stays one:
nothing here turns a page into a collection or back (the `database.create { documentId }` and
`database.delete` operations remain for agents and the API, not for this UI). A page outside a
collection keeps its own keys: properties added there are that page's frontmatter, nothing else's.
Existing frontmatter is never lost or hidden (Lydie works on Obsidian vaults).

## What it does

**Values in the text** (`inline-values.tsx`): inline code such as `= this.total` shows the page's
value of that property instead of the code (`inlineValueKey` / `inlineValueText` in the plugin
API; `= this.file.name` is the title). It is Dataview's inline syntax and plain inline code in
the file, so nothing about the format changes. An editor extension draws the value as a widget
and hides the code (`[data-inline-value-source]`, styled in editor-content.css) until the caret is
in it; a click on the value puts the caret there. An overlay per editor reads the values (the
same live queries as the panel) and hands them to the extension. The `/` menu has "Value of
{Property}" for each of the page's properties. A row template that uses them, with a view
filtered to "this page", is a document template: an invoice shows its own number, total and line
items.

A `documents` header slot (`properties`), hidden on collection pages. Four situations:

- **A page in a collection** (its parent is a database): the collection's properties in order;
  values through `database.setValues`; "+ Add property" (`database.addProperty`, with the
  catalogue below), rename, change type, edit options (the shared `OptionList`), delete from each property's menu. Computed values
  (relation titles, rollups, formulas) come from a view query filtered to the page's title.
  Frontmatter keys the collection does not list (`strayEntries`) show in a quiet group at the
  bottom, "Not in {Collection}", with inferred types, editable, renamable and removable by key
  (`doc.setProperties`), each with "Add to collection": `database.addProperty` with the **same key**
  and the inferred type (a list's values become its options), so every page's existing values under
  that key show without being rewritten. Keys the collection fixes (title `name`, `ctime`, `mtime`)
  or reserved prefixes (`file.` …) get no such action (`canAdopt`).
  **Page layouts** (LYD-488, `Layouts.tsx`): the collection's `config.pageLayouts` decides per page
  which properties are pinned (a compact row of cells above the header, shown while the rest is
  collapsed; computed values are then still read), shown, or hidden behind "N more properties".
  A page's layout is picked by the value of one select or status property (`by`;
  `pageLayoutOf` in the contract: the layout whose `match` has the value, else the one with no
  `match`, else the first), so the kind of page is an ordinary value. "Layout" beside the header
  (quiet until hovered, or naming the page's layout when there are several) opens the editor:
  the layouts, name, "Pages pick a layout by", "Used when {Kind} is" (an option belongs to one
  layout), "Use for this page" (sets the value), and Pinned / Shown / Hidden per property; each
  change is one `database.update { pageLayouts }`. Without layouts every property shows; the first
  edit saves a "Default" layout.
  A **button** property (LYD-501) shows the shared `ButtonValue` instead of a value: pressing it
  runs its actions on the page (`database.pressButton`); its actions are set from the collection's
  column menu ("Edit button…").
- **A page shared without its collection** (LYD-247: a guest receives the page and the collection's
  `database_properties`, not the collection or its views; `database.properties` live query): the
  definitions in order, values edited by key with `doc.setProperties`, no schema editing, no "Add
  property"; computed values are not available.
- **A page outside a collection with frontmatter**: "Properties", the frontmatter keys in order;
  types read from the values (`infer.ts`, as Obsidian does), with the last type chosen for a key
  remembered per device as the tie-breaker. Edit, rename (one `doc.setProperties` with set + unset),
  change type (`convertValue`), remove. "+ Add property" (`AddToPage`, "Adds a property to this
  page only.") adds a key to this page alone: name and type (`PAGE_TYPES`, no catalogue),
  `doc.setProperties` with the type's starting value, the type remembered for the key. Under the
  form, a secondary "Move to a collection…" (`MoveToCollection.tsx`: a `PickerDialog` over
  `database.list`, then `doc.move` under the chosen collection, whose properties the page then
  has; its own keys show under "Not in {Collection}"). In a connected folder (`useConnectedPage`:
  a GitHub repository's pages, marked by the publishing plugin) there is no move: the frontmatter
  is the file's own, set file by file for whatever builds the site (`sidebar`, `showTitle`).
- **A page outside a collection with no frontmatter**: nothing, and no page-menu entry either: it
  gets properties by being moved into a collection.

Page options (`icon`, `cover`, `cover-position`, `full-width`: `PAGE_OPTION_KEYS` in the plugin
API) are frontmatter but not properties: they never show here, in either group, and are never
adopted into a collection (`canAdopt`). Their own controls (page-decor, the page menu) set them.

Collapsed state is per device (`app.storage`).

### Look

Rows have the document tree's form, so the two read as one design: 30 px rows in 32 px slots,
`rounded-lg`, names in 14 px medium gray-600 with the type's icon (`TypeIcon`) in the tree's 20 px
icon box, gray-950/3 on hover and /5 while a row's popover is open, the tree's focus ring. Values
use the same box; a value's editor opens over it (`EditorPopover`, as the table's cells do),
spanning the row for typed values and at the picker's own width otherwise. A row's action ("Add to
collection") shows on hover or focus, and always on a touch screen (`pointer-coarse:`). The header is a sidebar section title ("Properties 3", `text-xs font-medium`, sentence case) with
the tree's caret (`CollapseArrow`). The panel bleeds 8 px into the margin so names line up with the
title. Menus and the add form: a name field, the types as an icon grid (`TypeGrid`), actions
with icons. If the tree's rows change, change `ui.tsx` with them.

### The catalogue (property reuse)

Adding a property to a collection (the row panel's "+ Add property") suggests properties other collections have whose name starts with what was typed ("Status · from
Projects · 4 options"); picking one copies name, type and settings (new option ids). Derived on
open from `database.list` and `database.get` (`backend.query`); nothing stored. Relations, rollups
and formulas are not suggested (their settings point at other properties).

## Layout

- `PropertiesPanel.tsx`: the slot, the four situations, `PropertyRow`, property menus.
- `MoveToCollection.tsx`: "Move to a collection…", `notifyFailure`, `TYPES_KEY`.
- `Layouts.tsx`: page layouts: `LayoutButton`, `LayoutEditor` (`layoutOfPage`, `placeProperties`: the
  contract's collection model, shared with the phone).
- `PropertyForm.tsx`: name + type + catalogue suggestions.
- `ui.tsx`: the tree-row classes, `IconBox`, `TypeGrid`, menu parts.
- `collection.ts` (pure): stray keys, `canAdopt`, `adoptedProperty`, catalogue helpers.
- `infer.ts` (pure): types from values.

## Tests

`bun test`: `infer.test.ts`, `collection.test.ts`, `SharedRow.test.tsx` (LYD-247), `Layouts.test.tsx` (pinned/hidden by a page's kind, the editor) and `Collections.test.tsx` (fake backend: nothing for a
loose page without frontmatter, frontmatter editable, a key added to a loose page (never its parent
made a collection), move into a collection, a key added to a connected folder's page (no move),
"Not in …" and "Add to collection", catalogue suggestions). The shared editors themselves
are tested in `@lydie/plugin-api` (`src/databases/PropertyEditor.test.tsx`). End to end: the
"properties panel" test in `apps/web/e2e/databases.e2e.ts`.
