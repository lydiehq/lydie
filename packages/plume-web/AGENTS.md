# AGENTS.md - @lydie/plume-web

A Plume preset (keymap, named commands, input rules, block definitions) running inside
`prosemirror-view`, so the web and the native editors behave the same from one definition.
ProseMirror's own view draws and takes DOM input; there is no text model or view protocol here.
Licence: MIT. For Plume itself, `packages/plume/AGENTS.md` and its README.

## May depend on

`@lydie/plume`; ProseMirror's `-model`, `-state`, `-transform`, `-history`, and `prosemirror-view`
as a peer. Never `prosemirror-keymap`, `-inputrules` or TipTap: the preset is the definition.
Nothing of Lydie's, tests included.

## Rules

- Behaviour belongs in the preset, not here. A difference from the Session is a bug in one of
  them, or a recording marked `differs` saying why.
- What the Session does besides the preset (input rules, taking a rule back, plain paste,
  format) comes from `@lydie/plume`'s exports, never a copy.
- Input rules run once the text is in the document, never during a composition, and at
  `compositionend` once prosemirror-view has read the composed text. Each is its own undo step;
  Backspace right after one takes it back.
- Keys go by Plume's names (`keyNames(event, mac)`, tried in prosemirror-keymap's order;
  `event.code` for letters and digits with a modifier, except AltGr off a Mac). ArrowUp and
  ArrowDown from a caret reach the preset only on a block's first or last line
  (`view.endOfTextblock`), as a native adapter sends them.
- A paste tries the preset's `paste` first; plain text is then the Session's (one paragraph a
  line). HTML is the browser's to parse.
- A container made closed around the caret is open while the caret is in it (`src/caret-fold.ts`, the
  Session's `openForCaret`). `plumePlugins` marks it with a node decoration; a node view that hides
  closed content asks `isOpenForCaret(decorations)`, and its button tries `closeForCaret` first.

## Public API (`src/index.ts`)

- `plumePlugins(preset, { mac?, onRequest?, paste? })`: the preset as ProseMirror plugins, its own
  `plugins` last. `onRequest(request, view)` gets what the preset's commands ask of the host
  once the view shows the state they were made in. `paste: false` leaves pasting to
  ProseMirror and the host.
- `runCommand(view, name, args)`, `canRun(state, name, args)`: the preset's named commands.
- `formatState(state, preset)`: what a Session's `Update.format` reports, for toolbars.
- `createEditor(element, { schema, doc?, preset, plugins?, history?, mac?, onRequest?, nodeViews?,
props? })`: an `EditorView` with those plugins (and prosemirror-history unless `history:
false`); `{ view, destroy, command, format }`.
- `onTextClick(handler)` around every `handleClick` or `handleClickOn` that opens something or acts: a drag or a
  Shift-click selects, and is no click (prosemirror-view 1.43 and later calls the handlers for a drag in a
  read-only page too). `onButtonPress(button, act)` for a button in a node view: not when the press wandered off;
  the selection stays, and does not matter.
- `plainViews(schema, preset)`: plain DOM for nodes and marks without `toDOM` (Plume's schemas
  are headless), for tests, the demo and a first try. A folded container hides what its
  definition folds and shows a fold row whose button sends `unfold`; a foldable one has a
  button for `toggle`, a task a checkbox.

## Tests

`test/replay-suite.ts` replays a package's recordings (`packages/plume/conformance` from
`src/conformance.test.ts`, Lydie's from `packages/plume-lydie`)
through a Plume `Session` (with the reference view and `expectInStep`) and through this package in
happy-dom, and requires equal documents, selections and format after every step. Typing is
`handleTextInput` with prosemirror-view's own default transaction, keys are `keydown` events as a
US Mac keyboard sends them, taps click the buttons `plainViews` draws, and a key nothing handled
gets the browser's deletion. It proves the plugins and the preset, not the browser's editing, IME
or selection. Recordings with a step prosemirror-view has no part in (the phone's cell sheet,
blocks picked by their handles, HTML) are left to the native adapters; the test lists them.

`bun run test:e2e` replays the same recordings in a real browser: typing, keys and composing are
the browser's own, the rest goes through `test/web.ts`. `BROWSER=webkit` or `firefox` picks the
engine. Only Chromium has an input method to drive (CDP's `Input.imeSetComposition`), so only there are
the recordings run in which a composition stays open over several steps or a keyboard corrects a word;
elsewhere its events are made around the browser's own edits, which is not what a real one does.
`e2e/ledger.json` has the steps where prosemirror-view itself does otherwise, with the reason.

HTML is read by `src/clipboard-parser.ts`: prosemirror-model's parser, but for the spaces at the edges,
which are as `@lydie/plume/html` has them.

## Demo

`bun run demo` (port 4321): @lydie/plume's sample page in the standard preset. `?pair` puts the
phone's kind of adapter (@lydie/plume's demo view over a session from plume-yjs) beside
prosemirror-view on two Y.Docs exchanging updates and awareness in the page (`demo/pair.ts`;
demo files are no package's API).
