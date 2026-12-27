# AGENTS.md - @lydie/plume

A rich-text engine for native text views: ProseMirror's state with a text model and a view
protocol in place of `prosemirror-view`. Plain JavaScript, no DOM, no Node; it runs in
JavaScriptCore, Hermes and QuickJS. Licence: MIT. Working name: it becomes its own repository
once adapters prove it. The specification is "Spec: Plume, ProseMirror state drawn natively on
every surface" in the Lydie workspace.

Read next: `README.md` (what it is, a session, a host, writing an adapter, commands),
`conformance/README.md` (the recordings every adapter replays), `DESIGN-nested.md` (tables as
grids of blocks), `native/ios/README.md` (the iOS adapter).

## May depend on

ProseMirror's own packages only: `prosemirror-model`, `-transform`, `-state`, `-commands`,
`-history`, `-schema-list`. Never `prosemirror-view`, `-keymap` or `-inputrules` (they need the
DOM), never TipTap. `@lydie/markdown` in tests and the demo only (Lydie's schema and fixtures).

## Rules

- Everything in `src/types.ts` crosses to an adapter, possibly in another language: plain JSON,
  no ProseMirror positions, offsets in UTF-16 code units inside one block.
- The session lives on the view's thread and `dispatch` is synchronous. An intent from another
  revision is not applied; the answer is the whole document (`reset`).
- A block's key never changes while the block exists; a split or join keeps the first block's
  key. Blocks are kept by node identity, so a transaction that replaces the whole document (a
  Yjs change) keeps the keys and objects of what did not change, and is mapped through what
  differs (`mappingOf`), so decorations and a composition survive it.
- Nothing walks every block on an edit in interpreted code: phones run this without a JIT,
  where a loop over 5,000 blocks costs a keystroke. Use the top-level range `TextModel.update`
  finds and native array methods; building blocks avoids spreads, closures and `for...of`.
  `bun run bench`'s "no JIT" column is the one that counts.
- `src/fast-index.ts` replaces ProseMirror's walks from a fragment's first child
  (`Fragment.findIndex`, `ContentMatch.matchFragment`) for long fragments. It patches the
  prototypes once, from the `Session` constructor, must answer exactly what the originals do
  (`fast-index.test.ts`), and is removed with one call. `childStart(fragment, index)` uses it.
- `Update.format.can` is computed again only when the selection's context changes
  (`Availability` in `format.ts`): a tracked command must not depend on the caret's offset in a
  block, and a preset's mark and block-type checks answer from the selection
  (`checkedLocally`).
- A command that looks at the state a transaction leads to uses `stateAfter` (no plugins),
  never `state.apply`: a plugin's `apply` may act outside the state (the Yjs binding writes Yjs
  there).
- A fold has two states: the document's (the definition's `folded`) and, over it, the view's
  (`TextModel.folds`, by a find or a reader), which ends when the document's changes. What is
  hidden has no blocks, so a position in it maps to the fold's row; `TextModel.hiding(pos)` says so.
- The model is made lazily for `snapshot(first)`: whatever needs more than the first blocks goes
  through `update` or `toPoint`, which make the rest.
- Decorations change only the blocks they are on, and only those in the part an update touched
  are cut again (`Decorations.sync`).
- Presets go by node and mark names and leave out what a schema lacks: `standardPreset` by
  TipTap's StarterKit, `lydiePreset` adds Lydie's nodes. Where the preset and the web editor
  (TipTap) differ, the preset does what the web did; `packages/editor`'s tests and plume-web's
  conformance test hold it to that.
- What a session emits is deterministic (keys, request ids): recordings are compared across
  engines.
- New behaviour goes through the reference view and `expectInStep`; a change to what a view
  receives changes the recordings (`bun run conformance`, reviewed in the same change).

## Public API (`src/index.ts`)

- `new Session({ schema, doc?, ...preset, plugins?, history?, undo?, mac? })`: `snapshot()`,
  `dispatch(intent)` → `Update`, `transact(tr)` (a change from elsewhere; subscribers get its
  Update), `subscribe`, `afterDispatch`, `setDecorations(group, inputs)` and `decorations`,
  `find(request)`, `quote(range?)`, `snapshot(first?)` and `more(count?)`,
  `changes()` (the top-level replacements since the last call, for saving; `@lydie/markdown`'s
  `saveChanges` takes them), `copy(range?)`, `can(name, args?)`, `state`, `blocks`. During a
  dispatch, `transact` and `setDecorations` send nothing: their change arrives in that Update.
- `editable: false` (or `setEditable(false)`): the person selects and copies; whatever they do
  that would change the document is refused (`handled: false`, typed text put back), plugins'
  appended changes too, and only `transact` changes it. `batch(run)`: several changes from
  elsewhere in one Update.
- `createHost(own?)`: the same with JSON strings and sessions by number, for a bundle
  (`bun run bundle` → `dist/plume.js`, `globalThis.Plume`); its default preset reads and writes
  clipboard HTML. `open` takes `editable`. `createHostParts` is the host with its table of
  sessions, for `@lydie/plume-yjs/host`. `standardSchema` is what a host gets when it sends no schema.
- `standardPreset(schema, options)`, `lydiePreset(schema, options)`: block definitions, keymap,
  commands, input rules, plugins, paste. Options: `mac`; `tables: "object"` (default: a table is
  one object, cells change through `editCell`) or `"grid"` (cells are containers;
  `gridTables(preset)` does it to any preset, `CellSelection` is its selection); for a host that
  runs the preset in its own editor, `fold: "editor"` and `blocks` (`SelectedBlocks`: a
  selection of whole blocks of its own, besides `BlockSelection`). `@lydie/plume/lydie` has what
  such a host's views share with the preset: labels, `parseWikiLink`, `closedEnds`, `headingAsLine`.
- A `Preset`/`SessionConfig` may have `paste(state, clip)`, `parseHTML(html)` and
  `toHTML(slice)`. `@lydie/plume/html` (a separate entry, so a host with a DOM does not load it)
  has `htmlClipboard(schema)`, `readHTML`, `writeHTML`: clipboard HTML without a DOM, by node and
  mark names. `html/lydie.ts` writes and reads Lydie's own nodes as @lydie/editor's `renderHTML`
  has them; `clipboard-html.test.ts` there compares the two.
- Commands ask the host through `Update.requests` (`request(tr, ...)`); one with an `id` is
  answered by the command `respond`.
- For plume-web, which runs the preset inside prosemirror-view: `runInputRules`, `undoInputRule`,
  `firesOnReturn`, `pasteText`, `formatState`, `normalizeKey`, the turn-into functions, `named`.
- `TextModel`, `BlockSelection`, `editNatively`, `topLevelChanges`, the input-rule builders
  (`textblockTypeRule`, `wrappingRule`, `markRule`; each its own undo step, taken back by a
  Backspace right after it), and the protocol's types.

## Tests

- `bun run test`. `@lydie/plume/testing` exports the helpers for the other Plume packages:
  `ReferenceView` (`test/view.ts`, an adapter without a text view that throws when a patch does
  not fit what it holds) and `expectInStep` (`test/open.ts`: the view, the incremental model and
  a model built fresh agree). The random-editing test in `src/session.test.ts` runs them over
  @lydie/markdown's fixtures, with a grid table and `changes()` checked as it goes.
- `src/conformance.test.ts` fails when `conformance/*.json` no longer matches the engine.
  `bun demo/replay.ts` replays the recordings through the demo's adapter in headless Chromium.
- `bun run demo` (port 4320): a browser stand-in for a native view, no prosemirror-view.
- The bench and the bundle shell out (`jsc`, `Bun.build`) and are never run by the tests.
