# AGENTS.md - @lydie/plume

A rich-text engine for native text views: ProseMirror's state (`prosemirror-model`, `-transform`,
`-state`) with a text model and a view protocol in place of `prosemirror-view`. Plain JavaScript, no
DOM, no Node. Working name; it becomes its own repository once adapters prove it. Licence: MIT.

The specification is the page "Spec: Plume, ProseMirror state drawn natively on every surface" in
the Lydie workspace.

## May depend on

ProseMirror's own packages only: `prosemirror-model`, `-transform`, `-state`, `-commands`,
`-history`, `-schema-list`. Never `prosemirror-view`, `-keymap` or `-inputrules` (they need the DOM),
never TipTap. `@lydie/markdown` is for tests: Lydie's schema and fixture documents.

## Rules

- Everything in `src/types.ts` crosses to an adapter, possibly in another language: plain JSON, no
  ProseMirror positions, offsets in UTF-16 code units inside one block.
- The session lives on the thread the view lives on, and `dispatch` is synchronous. An intent from
  a revision other than the current one is not applied; the answer is the whole document (`reset`).
- Nothing may walk every block on an edit in interpreted code. Phones run this without a JIT, so a
  loop over 5,000 blocks costs what a whole keystroke may. Use the top-level node range
  `TextModel.update` finds, and native array methods (`slice`, `concat`, `indexOf`). `bun run bench`
  shows it: the "no JIT" column is the one that counts. Its "host" lines split opening a document
  into its parts; building blocks avoids spreads, closures and `for...of`, which cost the most
  without a JIT.
- ProseMirror walks a fragment's children from the first to find a position
  (`Fragment.findIndex`) and to match content (`ContentMatch.matchFragment`, behind every
  `canReplace`). `src/fast-index.ts` replaces both walks for fragments with many children with a
  chunked table and a memo, derived from the previous fragment when typing replaces one child. It
  patches ProseMirror's prototypes once, from the `Session` constructor; it answers exactly what
  the originals answer (`fast-index.test.ts` compares them), and removing it is one call.
- `Update.format.can` is computed again only when the selection's context changes (`Availability`
  in `format.ts`: the types and attributes of the nodes around it and their neighbours, edges,
  stored marks, undo). A tracked command must not depend on the caret's offset inside a block. A
  preset's mark and block-type checks answer from the selection (`checkedLocally` in
  `preset.ts`), since ProseMirror's walk the top level from the start.
- A command that looks at the state a transaction would lead to builds it with `stateAfter`
  (no plugins), never `state.apply`: a plugin's `apply` may act outside the state, as the Yjs
  binding writes to Yjs there. `childStart(fragment, index)` is where a child starts, from the
  fast index when the fragment has one.
- Decorations change only the blocks they are on: a block whose pieces changed gets an `update`
  without `text`, the rest keep their objects. Only decorations in the part of the document an
  update touched are cut again (`Decorations.sync`).
- A transaction that replaces the whole document is mapped through what actually differs
  (`mappingOf` in `session.ts`), so decorations and a composition survive a Yjs change.
- Blocks are kept by node identity, so a transaction that replaces the whole document (how a Yjs
  binding applies a remote change) still keeps the keys and objects of what did not change.
- A block's key never changes while the block exists. A split or join keeps the first block's key.
- Schema-agnostic: `standardPreset` goes by TipTap's StarterKit names and leaves out what a schema
  lacks. `lydiePreset` adds Lydie's own nodes, also by name; it moves out with the first adapter
  that is not Lydie's.

## Public API (`src/index.ts`)

- `createHost()`, `standardSchema`: see "Hosts in another language".
- `new Session({ schema, doc?, ...preset, plugins?, history?, undo?, mac? })`: one document being
  edited. `undo` says whether there is something to undo and redo when `history` is false (a
  Yjs binding's undo manager).
  - `snapshot()`: the blocks, selection and format a view starts from.
  - `dispatch(intent)`: what the person did, answered with an `Update` (patches, selection, format,
    requests). A `command` intent with `block` (a block's or container's key) runs as if the
    selection were on that block, and leaves the selection where it was ("turn into" from a
    block's menu).
  - `Update.requests`: what commands ask of the host, which only the app can do: `{ type:
"openLink", node, attrs }` (Mod-Enter on a wiki link) and `{ type: "host", name, payload }`
    ("editLink" from Mod-k, with the link's `href`; "createSubPage" from Mod-Alt-9 and
    `insertSubPage`, with an `id`). A request with an `id` waits for the host's answer, the
    command `respond` with `{ id, value }` (for a page: the link as ProseMirror JSON, or null);
    the preset keeps where the answer goes, following every change meanwhile. A command makes one with `request(tr, ...)`
    (the transaction meta `REQUEST`); the host JSON carries them in each Update.
  - `transact(tr)`: a change from elsewhere; subscribers (`subscribe`) get its `Update`. During
    a dispatch (from a plugin or an `afterDispatch` listener) it and `setDecorations` send
    nothing: their change arrives in that dispatch's `Update`.
  - `afterDispatch(listener)`: once per intent, after all its transactions, before its `Update`
    is made (a binding publishes presence here).
  - `changes()`: what changed at the top level since the last call (since opening, the first
    time), for a host that saves only that: `{ replacements: [{ from, to, nodes }], count }` or
    null. `from`–`to` are indexes into the document as it was at the last call, `nodes` the
    nodes now there as JSON, in order and not overlapping; `count` is how many there are now.
    Found by node identity (`topLevelChanges`), not from steps. `@lydie/markdown`'s `saveChanges`
    takes them. The host has it as `changes(id)`.
  - `copy(range?)`, `can(name, args?)`, `state` (the ProseMirror `EditorState`), `blocks`.
  - `setDecorations(group, decorations)`: replaces one named group ("find", "threads",
    "presence") of ranges that are not in the document, given in ProseMirror positions
    (`DecorationSpec`: `id`, `type`, `from`, `to`, `attrs`; `from === to` is a caret). They are
    mapped through every transaction (text typed at an edge stays outside; a range whose text is
    deleted is dropped, a caret stays) and reach the view as `Block.decorations`, in block
    offsets, one piece per block. `decorations` says where each group is now.
- `TextModel`: the document as blocks, and points to positions and back.
- Block selection (`BlockSelection`, JSON id `plumeBlocks`): whole sibling blocks, from an anchor
  block to a head block, as Notion selects them. A view gets it as a `SelectionRange` with
  `blocks: true` (anchor and head at the edges of the first and last view block it covers) and
  sends it as a `select` intent with `blocks: true` (a block's handle; a list item's line stands
  for the item). The standard keys: Escape selects the top-level block (with blocks selected it
  is the platform's), Shift-ArrowUp/Down grow or shrink it from the anchor, ArrowUp/Down select
  the block beside the head alone, Return puts the caret at the end of the anchor block,
  Backspace and Delete remove the blocks, typed text replaces them with a line of it, and in
  Lydie's preset Tab, Shift-Tab, Mod-d and Mod-Shift-Arrow act on them and keep them selected.
- Folding: a container definition's `folded(node)` keeps its content out of the text model. The
  view gets the first `shownWhenFolded(node)` children (none by default; a toggle's line), then
  one atom block of type `"fold"` (a button whose tap is the event `"unfold"`, handled by the
  container's `on.unfold`). Positions inside the hidden content map to the fold block; a
  selection on it selects the container. Unfolding is a transaction like any other: the fold
  block is spliced out and the hidden blocks in.
- `standardPreset(schema, { mac? })`, `lydiePreset(schema, { mac?, fold?, blocks? })`: block
  definitions, keymap,
  commands, input rules, and for Lydie `plugins` and `paste`. `mac` leaves out shortcuts the
  web binds only off Apple keyboards (Notion's Ctrl-Shift digits). A `Preset` may hold
  `plugins` (appendTransaction rules; a session's own `plugins` replace them when spread over the
  preset, so list both, as `collaborate` does) and `paste(state, { text, fragment })`, tried
  before the default paste (`fragment` a `Slice` or null).
- Where the preset and TipTap differ, the preset does what TipTap did: a mark key on a partly
  marked selection marks all of it (and `format.marks` lists a mark only when it covers the
  selection), Shift-Return leaves a code block (`exitCode`), Return carries the caret's marks
  but a link's to the new line, and taking a rule back also takes back what plugins appended to
  its transaction (`AppliedRule.appended`).
- For a host that runs the preset in its own editor (the web): `fold: "editor"` writes the folds
  the preset makes as `open`/`closed` (default `+`/`-`, @lydie/markdown's); `blocks` (a
  `SelectedBlocks`: `range(state)`, `select(doc, from, to)`, and `selectOne(doc, pos)` for what
  Escape selects) lets Mod-d, Mod-Shift-Arrow and Tab
  act on a selection of whole blocks the preset does not know and keep it; every rule has a
  `name` to find or replace it by (`named`); `turnInto`, `canTurnInto`, `canTurnRangeInto`,
  `turnIntoTargets` are exported and the `turnInto` command takes `{ type, range? }`; insert
  commands also take the web's shapes (`insertFootnoteReference("a")`, a kind, a target). Rules
  never fire in inline code, and Return runs the rules that take in a newline (`firesOnReturn`:
  "```ts" then Return makes a code block) instead of splitting.
- Lydie's preset beyond keys, as the web editor has it: the document ends in an empty paragraph
  (TipTap's TrailingNode), a caret in a closed toggle's hidden blocks goes to the end of its
  line, closed callouts fold (`"-"` and `"closed"` alike; a toggle shows its line), a heading
  pasted into a list item's, to-do's, quote's or toggle's line goes in as text, and a URL pasted
  over a selection links it, and `![alt](src)` makes an image. Delete at the end of a list item joins the next item (TipTap's
  ListKeymap) and Delete in an empty block removes it (TipTap's `deleteCurrentNode`).
- HTML on the clipboard: a `Preset` or `SessionConfig` may have `parseHTML(html)` (a `Slice`, or
  null to leave the text) and `toHTML(slice)`. A `paste` intent with `html` and no `fragment`
  goes through `parseHTML`, then the preset's `paste` as any fragment does; `copy` adds `html`
  when there is `toHTML`. `@lydie/plume/html` (a separate entry, so a host with a DOM does not
  load it) has `htmlClipboard(schema)`, both hooks without a DOM: `readHTML(html, schema)` reads
  what Apple Notes, Google Docs, Notion, GitHub and browsers put on the pasteboard (paragraphs,
  headings, nested and task lists, quotes, code, rules, breaks, the usual marks and Google Docs'
  styled spans, links, images, tables) into the node and mark names StarterKit and Lydie use,
  leaving out what the schema lacks and keeping everything else as its text; `writeHTML` writes
  the same set. plume-web leaves HTML to the browser's parser.
- The web's `/` menu, for a host's own: every entry has a preset command with the same result
  (`packages/editor/src/slash-preset.test.ts` runs both): `setParagraph`, `setHeading({ level })`
  and `setCodeBlock` set the block type as TipTap's `setNode` does (out of a list first when it
  cannot be set inside one; the keys' `paragraph`, `heading` and `codeBlock` toggle), lists turn a
  heading into a list item, `horizontalRule` puts the caret after the rule,
  `insertTable({ rows, columns, header })` (TipTap's `cols` and `withHeaderRow` too) puts it in
  the first cell, and `insertImage({ src, alt })` adds an image at the caret.
- Tables: `tables: "object"` (the default, for both presets) makes a table one atom block whose
  cells change through the event `editCell`; `tables: "grid"` makes the table, its rows and its
  cells containers (`gridTables(preset)` does it to any preset), so a cell's paragraphs are
  blocks like any other: typing, marks, input rules (those that need another block type do
  nothing where a cell holds one paragraph), decorations and Yjs need nothing new. The keys are
  the web's (prosemirror-tables and TipTap's table keymap): Tab selects the next cell's text and
  adds a row after the last, Shift-Tab the previous; Return breaks the line where a cell holds one
  paragraph (Markdown's); Backspace at a cell's start joins nothing; ArrowUp and ArrowDown from a
  cell's first or last line go to the cell above or below, or out of the table; Shift-Arrow at a
  cell's edge selects cells (`CellSelection`, JSON id `plumeCells`), as does a `select` from one
  cell into another; typed text clears them into the head cell; Backspace and Delete empty them,
  or remove the table when all are selected. Pasting is prosemirror-tables' too
  (`pasteIntoTable`, the grid's `paste`): copied cells go in cell by cell from the caret's cell,
  the table growing where they reach past it; into selected cells they are repeated or cut to
  fill them, and other content goes into each. In Lydie's preset ArrowDown from the last row of
  a table that ends its container stops in a new line there, as below other closed blocks. A container style's `at.outer` is the containers
  around it (a cell takes its row from there).
- `textblockTypeRule`, `wrappingRule`, `markRule`: input rules that run after the text is in the
  document, since the native view has already shown it, and each is its own undo step
  (`closeHistory`). A rule's transaction carries the meta
  `INPUT_RULE` ("inputRule", TipTap's name), so a collaborative undo starts a step there. A `delete backward character` intent
  right after a rule fired (no transaction between) takes the rule back and leaves the typed text.
- `runInputRules(state, rules)`, `undoInputRule(state, applied)`, `pasteText(state, text)`,
  `formatState(state, preset)`: what the Session does besides the preset, for
  `@lydie/plume-web` to do the same inside prosemirror-view.
- `editNatively(block, from, to, text, marks?)`: what a view must show after changing text
  itself. The rule every adapter (iOS, Rune) implements, so plain typing needs no patch:
  inserted text takes the formatting of the character before it, except text typed where the
  view itself just deleted text (an `edit` with empty `text`, and the caret not moved since),
  which takes the marks the first deleted character had. Decorations move as above. The
  engine does the same to the document, as prosemirror-view does after a deletion the browser
  made: a deletion inside a block, by `edit` or by a `delete` intent no key handled, keeps its
  marks for the next text typed (`ensureMarks`). Where a view and the engine still differ, the
  engine's patch puts the view right.
- Types: `Block`, `Container`, `Decoration`, `DecorationSpec`, `Intent`, `Update`, `Patch`, `Point`, `ViewNode`, `BlockDefinition`.

## Tests

`@lydie/plume/testing` (`test/index.ts`) exports the helpers below for the other Plume packages.
`test/view.ts` is a reference adapter without a text view: it changes text itself, applies patches,
and throws when a patch does not fit what it holds. `expectInStep` (`test/open.ts`) checks that the
view, the engine's incremental model and a model built fresh from the document agree. New
behaviour goes through both; the random-editing test in `src/session.test.ts` runs them over Lydie's
fixture documents.

## Conformance

`conformance/*.json` are recordings every adapter replays: a script's steps at the adapter's
level (native typing, intents, remote changes, decorations) with what the view must hold after
each (blocks with ordinal keys, selection, toolbar marks and block, handled, requests).
`conformance/README.md` is the format and how to replay it. The scripts are
`test/conformance-scripts.ts`; `bun run conformance` records them, and `src/conformance.test.ts`
fails when a recording no longer matches the engine. plume-web's conformance test takes its
scripts from these files. The host has `transact(id, steps)` for a recording's remote steps.

## Demo

`bun run demo` serves `demo/` on http://localhost:4320: a page that edits through the engine. Its
adapter (`demo/view.ts`) works the way the native ones will. The browser changes text inside one
block by itself and the adapter reports what the text became; everything else is refused and sent
as an intent; patches are applied block by block. There is no `prosemirror-view` in it. It draws
what the protocol carries: decorations (a find box, a collaborator's caret and name), fold rows
and foldable markers, blocks and cells selected as wholes, grid tables (on the editor's CSS grid,
so every block stays a child of the editor), objects; it pastes HTML through `@lydie/plume/html`
and keeps the marks of text it deleted for what is typed there. The panel beside the page lists
each intent with its patches and requests (the page answers `createSubPage` itself), and what a
save would send (`changes()`). Labels in the gutter are CSS, not text: text before an editable
line ends a browser's composition. `window.plume.view.mismatch()` says whether the screen, the
adapter and the engine agree. `bun demo/replay.ts` replays every conformance recording through
this adapter in headless Chromium (typing and composing through the browser's own input) and
says which pass. plume-web's demo (`?pair`) shows this adapter and prosemirror-view side by side
on two Y.Docs.

## Drawing a grid

With `tables: "grid"` a table arrives as containers, not as an object. Each block in a cell has,
among its `containers`, three in a row: the table (`style.grid`: `columns`, and `widths` in points
or null per column), the row (`style.row`: its index) and the cell (`style.cell`: `row`, `column`,
`rowspan`, `colspan`, `header`, `align`, `width`). An adapter that draws grids:

- Lays the blocks of one table container out as a grid: the blocks of a cell container stacked in
  that cell, at `cell.row` and `cell.column`, spanning `rowspan` and `colspan`. Blocks arrive row
  by row, cells left to right, so the next cell's first block is the next block. Columns without a
  width share what is left; `header` cells are drawn as headers, `align` aligns their text.
- Keeps typing native inside a cell's blocks, as in any other block. A `cell.column` counts the
  cells before it in its row; Markdown tables have no `rowspan`, and one that spans rows pushes
  the cells below it on, which the adapter must place.
- Draws a `SelectionRange` with `cells: true` as the cells in the rectangle between the anchor's
  cell and the head's (anchor at the start of its cell, head at the end of its), tinted, with no
  caret, and sends every key and typed text as intents while it lasts (`edit` with `applied:
false`), as for `blocks`.
- Sends the keys below. An adapter that cannot draw grids opens with `tables: "object"`.

## Keys an adapter sends

Native caret movement and native text editing stay the default. An adapter sends a `key`
intent instead, and moves natively when the answer is `handled: false`
(plume-web follows the same rule, asking `view.endOfTextblock` for the first and last line):

- While `selection.blocks` is set: every key, and typed text as an `edit` with `applied: false`.
  The view tints the blocks and shows no caret.
- Escape.
- ArrowDown on a block's last line, ArrowRight at its end: when the next view block is a `fold`
  block; or when the block is code (`code: true`) or a selected object (an atom block) and no
  next view block has the same containers (it is the last of its container: the engine adds a
  line below it).
- ArrowUp on a block's first line, ArrowLeft at its start: when the previous view block is a
  `fold` block (the caret goes to the end of the toggle's line).
- In a cell (a block inside a container with `style.cell`): Tab and Shift-Tab; ArrowUp on the
  block's first line and ArrowDown on its last, with or without Shift; Shift-ArrowLeft at its
  start and Shift-ArrowRight at its end; Return; and while `selection.cells` is set, every key.

## Hosts in another language

`createHost()` (`src/host.ts`) is the engine with strings of JSON in and out and sessions by number.
`bun run bundle` writes it as one plain script, `dist/plume.js`, that sets `globalThis.Plume`; it
runs in JavaScriptCore, QuickJS and Hermes as it is. Besides `open`, `dispatch` and `snapshot`
it has `decorate(id, group, json)` (an array of `DecorationSpec`, answered with an `Update`) and
`changes(id)` (`Session.changes()` as JSON). Each
Update's `requests` is for the host to act on. `standardSchema` is the schema a host gets when it
sends none.

## iOS proof (`native/ios`)

`Sources/PlumeKit` is the adapter: one `UITextView` on TextKit 2, the bundle in a JavaScriptCore
context on the main thread, and nothing of React Native. It is a pod (`PlumeKit.podspec`) that
Lydie's phone app wraps in an Expo module (`apps/mobile/modules/plume`). `Sources/Proof` is a Swift
app around it without an Xcode project. `./build.sh` builds it with `swiftc`, installs it on the booted simulator
and starts it; `./build.sh -selftest` drives the real text view the way the keyboard does (typing,
Return, Backspace, input rules, bold, marked text, a remote change) and prints the result;
`-selftest -long` times a 5,000-block document. It never opens the Simulator window.

What the adapter had to learn, and the next one will too:

- The text storage reports a wider range than what changed when it fixes attributes beside the
  edit (typing at the end of a line arrives as `"x\n"` replacing `"\n"`). Narrow it against the
  text the adapter holds before deciding whether an edit stayed inside one block.
- `shouldChangeTextIn` is not asked for a Backspace at the very start of the text: the text view
  subclass overrides `deleteBackward`.
- Attributes are not changed under marked text; those patches wait for the composition to end.
- Markers and quote bars are views laid over the text for the blocks on screen.

## Rune proof (`native/rune`)

A Rust crate: one Rune `TextEdit` holding the document, the bundle in QuickJS (`rquickjs`) in the
same process. Needs a Rust toolchain (rustup) and `bun run bundle` first. Keep the build out of the
repository, it is several GB: `CARGO_TARGET_DIR=~/Library/Caches/plume-rune-target`.

- `cargo test`: drives a headless Rune `Runtime` with keys, an input method and a remote change.
- `cargo run -- --snap out.png`: a picture of the window without opening one. `cargo run` opens it.

What this adapter had to learn:

- Rune says that the text changed, not what changed: the adapter keeps the text it last agreed on
  and reads the edit from the difference.
- Only keys can be taken before Rune acts (`on_input_key`): Return, Backspace and Delete at a
  block's edge, Tab and shortcuts go to the engine. Typed and input-method text is reported after.
- Offsets are UTF-8 bytes in Rune and UTF-16 in the engine; a divider is an empty line there and
  one object here.
- Rune's lines know paragraph, bullet, numbered, quote, code, heading and rule. Checkboxes,
  callouts, a second paragraph in a list item and nesting past three levels have no drawing yet.
- After a patch the whole `TextEdit` is set again (`amend_text`, `set_marks`, `set_blocks`). Fine
  for a proof, not for a long document.

## Not built yet

The real adapters (iOS and Rune have proofs; Android has none), drawing grids in
the iOS and Rune adapters (the engine has them, `tables: "grid"`), opening a document lazily. In Lydie's preset now, as the web has
them: TipTap's Delete that hoists a branching nested list, the line below a container's last
code block or object (no undo step, gone again when left unused), and block selection across
parents and past a container's edge (the web's `blocksBetween`, `extendBlocks`, `moveBlocks`).
