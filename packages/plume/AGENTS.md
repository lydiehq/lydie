# AGENTS.md - @lydie/plume

A rich-text engine for native text views: ProseMirror's state with a text model and a view
protocol in place of `prosemirror-view`. Plain JavaScript, no DOM, no Node; it runs in
JavaScriptCore, Hermes and QuickJS. Licence: MIT. Working name: it becomes its own repository
once adapters prove it. The specification is "Spec: Plume, ProseMirror state drawn natively on
every surface" in the Lydie workspace.

Read next: `README.md` (what it is, a session, a host, writing an adapter, commands), `SPEC.md` (the
definition format and every built-in),
`conformance/README.md` (the recordings every adapter replays), `DESIGN-nested.md` (tables as
grids of blocks), `native/ios/README.md` (the iOS adapter).

## May depend on

ProseMirror's own packages only: `prosemirror-model`, `-transform`, `-state`, `-commands`,
`-history`, `-schema-list`. Never `prosemirror-view`, `-keymap` or `-inputrules` (they need the
DOM), never TipTap. Zod in `src/definition/schema.ts` alone, which no phone bundle loads. Nothing of
Lydie's, tests included (`bun run check:boundaries`, rule e): tests write documents with
`test/markdown.ts` on `test/schema.ts`, and what needs Lydie's blocks is in `packages/plume-lydie`.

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
  (`Fragment.findIndex`, `Fragment.cut`, `ContentMatch.matchFragment`, `Node.replace`) for long
  fragments. It patches the prototypes once, from the `Session` constructor, must answer exactly
  what the originals do (`fast-index.test.ts`), and is removed with one call.
  `childStart(fragment, index)` uses it. It also remembers which children the last changes were
  to (`changeBetween`), so the model compares those and not the whole document.
- `Update.format.can` is computed again only when the selection's context changes
  (`Availability` in `format.ts`): a tracked command must not depend on the caret's offset in a
  block, and a preset's mark and block-type checks answer from the selection
  (`checkedLocally`).
- A command that looks at the state a transaction leads to uses `stateAfter` (no plugins),
  never `state.apply`: a plugin's `apply` may act outside the state (the Yjs binding writes Yjs
  there).
- A fold has two states: the document's (the definition's `folded`) and, over it, the view's
  (`TextModel.folds`, by a find, a reader, or the caret in a container made closed), which ends when the document's changes. What is
  hidden has no blocks, so a position in it maps to the fold's row; `TextModel.hiding(pos)` says so.
- The model is made lazily for `snapshot(first)`: whatever needs more than the first blocks goes
  through `update` or `toPoint`, which make the rest.
- Decorations change only the blocks they are on, and only those in the part an update touched
  are cut again (`Decorations.sync`).
- Behaviour is data. An app's blocks, rules, commands and keys are a definition; what they name is in
  `src/definition/registry.ts`, which is closed. A new built-in goes there with its parameters, in
  `SPEC.md` (a test looks for it), and in the version of the format once it is released. No callbacks.
- Built-ins find nodes and marks by role (`Names` in `src/names.ts`), never by a literal name. The test
  that renames every node replays the recordings to hold this. Code without a definition at hand
  (selections, clipboard) asks `namesOf(schema)`.
- Where a built-in and TipTap differ, it does what TipTap did, unless a recording says otherwise.
- No step or rule splits a table: one that puts a block at the selection asks `takesBlock` (`src/grid.ts`)
  first.
- What a session emits is deterministic (keys, request ids): recordings are compared across
  engines.
- New behaviour goes through the reference view and `expectInStep`; a change to what a view
  receives changes the recordings (`bun run conformance`, reviewed in the same change).

## Public API (`src/index.ts`)

- `new Session({ schema, doc?, ...preset, plugins?, history?, undo?, mac? })`: `snapshot()`,
  `dispatch(intent)` → `Update`, `transact(tr)` (a change from elsewhere; subscribers get its
  Update), `subscribe`, `afterDispatch`, `setDecorations(group, inputs)` and `decorations`,
  `find(request)`, `quote(range?)`, `snapshot(first?)` and `more(count?)`,
  `changes()` (the top-level replacements since the last call, for saving), `copy(range?)`, `can(name, args?)`, `state`, `blocks`. During a
  dispatch, `transact` and `setDecorations` send nothing: their change arrives in that Update.
- `editable: false` (or `setEditable(false)`): the person selects and copies; whatever they do
  that would change the document is refused (`handled: false`, typed text put back), plugins'
  appended changes too, and only `transact` changes it. `batch(run)`: several changes from
  elsewhere in one Update.
- `createHost(own?)`: the same with JSON strings and sessions by number, for a bundle
  (`bun run bundle` → `dist/plume.js`, `globalThis.Plume`); its default preset reads and writes
  clipboard HTML. `open` takes `editable`. `createHostParts` is the host with its table of
  sessions, for `@lydie/plume-yjs/host`. `standardSchema` is what a host gets when it sends no schema.
- `loadDefinition(definition, { schema?, mac?, blocks? })` → `{ schema, preset }`; on a schema given, what it
  lacks is left out. `fitDefinition(definition, schema)`: the document for that schema.
  `standardDefinition()`, and `standardPreset(schema, { mac?, tables? })`: `tables: "object"` (default: a
  table is one object, cells change through `editCell`) or `"grid"` (`withGrid` in `./build` does it to any
  definition). `blocks` (`SelectedBlocks`) is a host's own selection of whole blocks.
- `./definition` has `parseDefinition`, `readDefinition` (from text, which shows a member written twice),
  `loadDocument` and `definitionSchema` (Zod); `./build` the helpers to write
  definitions in TypeScript; `./commands` the parts of built-ins a host's own views call.
- A `Preset`/`SessionConfig` may have `paste(state, clip)`, `parseHTML(html)` and
  `toHTML(slice)`. `@lydie/plume/html` (a separate entry, so a host with a DOM does not load it)
  has `htmlClipboard(schema, definition?)`, `readHTML`, `writeHTML`: clipboard HTML without a DOM, by role,
  and an app's own nodes by their `html`.
- Commands ask the host through `Update.requests` (`request(tr, ...)`); one with an `id` is
  answered by the command `respond`.
- For plume-web, which runs the preset inside prosemirror-view: `runInputRules`, `undoInputRule`,
  `firesOnReturn`, `pasteText`, `formatState`, `normalizeKey`, `named`.
- `TextModel`, `BlockSelection`, `editNatively`, `topLevelChanges`, the input-rule builders
  (`textblockTypeRule`, `wrappingRule`, `markRule`; each its own undo step, taken back by a
  Backspace right after it), and the protocol's types.

## Tests

- `bun run test`. `@lydie/plume/testing` exports the helpers for the other Plume packages:
  `ReferenceView` (`test/view.ts`, an adapter without a text view that throws when a patch does
  not fit what it holds) and `expectInStep` (`test/open.ts`: the view, the incremental model and
  a model built fresh agree). The random-editing test in `src/session.test.ts` runs them over
  `test/samples.ts`, with a grid table and `changes()` checked as it goes.
- `src/conformance.test.ts` fails when `conformance/*.json` no longer matches the engine
  (`bun run conformance`), `src/definition/definition.test.ts` when `definitions/` does not match the builders
  (`bun run definitions`). The first also fails when a built-in, command, key, rule or block of the definition
  is in no recording (`bun run coverage`, `test/gaps.ts`). An app records its own scripts with the same runner: a `Suite` for `record` and
  `writeRecordings`.
  `bun demo/replay.ts` replays the recordings through the demo's adapter in headless Chromium.
- The ProseMirror and Yjs libraries are pinned to exact versions, which the recordings and engines in other
  languages hold to. `bun run upstream` lists what is newer and which upstream tests changed;
  `bun run upstream:try` runs our tests on each in a copy, and what differs must be in `upstream/ledger.json`.
- `bun run demo` (port 4320): a browser stand-in for a native view, no prosemirror-view.
- The bench and the bundle shell out (`jsc`, `Bun.build`) and are never run by the tests.
- `KNOWN.md`: what is known to be wrong, loses nobody's text and is left for later.
