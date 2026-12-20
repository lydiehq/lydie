# AGENTS.md - @lydie/plume-web

Plume on the web. A Plume preset (keymap, named commands, input rules, block definitions) runs
inside `prosemirror-view`, so the web and the native editors behave the same from one
definition. No text model, no view protocol: ProseMirror's own view does the drawing and the
DOM input. Licence: MIT.

## May depend on

`@lydie/plume`; ProseMirror's `-model`, `-state`, `-transform`, `-history`, and `prosemirror-view`
as a peer. Never `prosemirror-keymap`, `-inputrules` or TipTap: the preset is the definition.
`@lydie/markdown` is for tests and the demo.

## Public API (`src/index.ts`)

- `plumePlugins(preset, { mac?, onRequest?, paste? })`: the preset as ProseMirror plugins, its own
  `plugins` last. `onRequest(request, view)` gets what the preset's commands ask of the host (a
  Session's `Update.requests`) once the view shows the state they were made in. Keys go by Plume's names
  (`keyNames(event, mac)`, tried in prosemirror-keymap's order; `event.code` for letters and
  digits when a modifier is down, except AltGr off a Mac). Input rules run once the text is in
  the document (`handleTextInput` inserts, then the rules run), never during a composition, and
  on `compositionend` once prosemirror-view has read the composed text. Backspace right after a
  rule takes it back (also what plugins appended to the rule's transaction), and each rule is
  its own undo step (`closeHistory`; the meta `INPUT_RULE` makes TipTap's Collaboration stop
  capture). Return runs the rules that take in a newline. A paste tries the preset's `paste`
  first; plain text is then the Session's (one paragraph per line). Plugins asked before these
  see plain text as a real slice; `paste: false` leaves pasting to ProseMirror and the host.
  ArrowUp and ArrowDown from a caret reach the preset only on the block's first or last line
  (`view.endOfTextblock`), as a native adapter sends them.
- `runCommand(view, name, args)`, `canRun(state, name, args)`: the preset's named commands.
- `formatState(state, preset)` (`@lydie/plume`'s): what the Session's `Update.format` reports,
  for toolbars.
- `createEditor(element, { schema, doc?, preset, plugins?, history?, mac?, onRequest?, nodeViews?, props? })`:
  an `EditorView` with those plugins and prosemirror-history; `{ view, destroy, command, format }`.
- `plainViews(schema, preset)`: plain DOM for node and mark types without `toDOM` (Plume's schemas
  are headless). `createEditor` puts them under the `nodeViews` given.

## Rules

- What the Session does besides the preset (input rules, rule undo, plain paste, format) comes
  from `@lydie/plume`'s exports, never a copy.
- Behaviour belongs in the preset, not here. A difference from the Session is a bug in one of
  them or a script with `differs` in the conformance test, saying why.

## Tests

`src/conformance.test.ts`: @lydie/plume's conformance recordings (`packages/plume/conformance`,
what a person does: type, compose, press a key, run a command, select, paste, a change from
elsewhere) run through a Plume `Session` (driven through Plume's reference view,
`@lydie/plume/testing`, and checked with `expectInStep` after each step) and through this package
in happy-dom with
`standardPreset` and `lydiePreset`; after every step the documents, selections and format states
must be equal. Typing is `someProp("handleTextInput")` with prosemirror-view's own default
transaction (`readDOMChange`'s inside a textblock, `keypress`'s across blocks); keys are real
`keydown` events as a US Mac keyboard sends them; a key nothing handled gets the browser's
deletion as prosemirror-view reads it back. This proves the plugins and the preset, not the
browser's DOM editing, IME or selection. Recordings with a step prosemirror-view has no part in
(a tap on a container, blocks picked by their handles, HTML) are left to the native adapters; the
test lists them. Grid tables also run on the web editor's schema, whose cells hold any blocks.
`test/setup.ts` registers happy-dom.

## Demo

`bun run demo` serves `demo/` on http://localhost:4321: the sample document of @lydie/plume's
demo in Lydie's preset (tables as grids), with a toolbar and a panel driven by `formatState`.
`window.plume` is the editor. `?pair` shows what the phone and the web will do: the same
document on two Y.Docs that exchange updates and awareness in the page, the phone's kind of
adapter (@lydie/plume's demo view over a session from plume-yjs's `collaborate`) on the left and
prosemirror-view with y-tiptap's plugins on the right, each showing the other's caret
(`demo/pair.ts`; demo files reach those packages by path and are no package's API).
