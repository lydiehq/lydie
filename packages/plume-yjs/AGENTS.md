# AGENTS.md - @lydie/plume-yjs

Binds a Y.XmlFragment to a Plume `Session`, so a native editor edits the same Yjs document as the
web editor (TipTap through `@tiptap/y-tiptap`), live. No view, no DOM, no Node. Licence: MIT.

## May depend on

`@lydie/plume`, `yjs`, `lib0`, `prosemirror-model`, `-state`, `-transform`. Never
`prosemirror-view` or TipTap at runtime. `@tiptap/y-tiptap`, `y-protocols` and `@lydie/markdown`
are for tests.

## Rules

- The Yjs layout is y-prosemirror's, by its own code: `src/y-tiptap` is the view-free part of
  `@tiptap/y-tiptap`, vendored because its only entry point loads `prosemirror-view`. Do not
  rewrite it; update it from upstream (`src/y-tiptap/README.md`).
- The binding does what y-prosemirror's sync, undo and cursor plugins do, step for step, minus
  snapshots. Where it differs, it says why (the position conversions it skips: each walks the
  fragment from the start).
- A remote change is one `session.transact` that keeps unchanged nodes as the same objects, so
  Plume keeps their blocks. It is marked so it is neither written back nor added to undo.
- Only the top-level children a change touched are converted, both ways. A local transaction
  that changed one top-level child in place (found by node identity, not step maps) updates only
  that child's Yjs element; a remote one rebuilds only the top-level elements its events are in,
  and replaces their content in place. Anything else (top-level children added, removed or
  moved) takes y-prosemirror's whole-fragment path. Position conversions (`src/positions.ts`)
  run y-tiptap's walks inside the top-level child and take where it starts from the document.
  `exhaustive: true` turns all of this off, for comparing.
- The binding writes from its plugin's state `apply`, as a view-free binding must: code that
  looks ahead at a state with changes (a command checking what would happen) builds it without
  plugins (`stateAfter` in Plume), or the binding would write that state to Yjs.
- Undo is a `Y.UndoManager` tracking only this binding's writes; the session runs with
  `history: false` and the binding's `undo` (`canUndo`, `canRedo` for `Update.format`). An input
  rule's transaction (meta `INPUT_RULE`) starts a new undo step, as TipTap's Collaboration
  extension does.

## Public API (`src/index.ts`)

- `collaborate(config, fragment, options?)`: a `Session` over the fragment with the binding's
  plugin, undo and redo; returns `{ session, binding }`. `options.carets` draws the other people
  in the session (`showCarets`).
- `new YBinding(fragment, { awareness?, user?, protectedNodes?, exhaustive? })`, for a host that builds the
  session itself: `initialDoc(schema)`, `plugin`, `commands` (`undo`, `redo`), `keymap`, then
  `attach(session)`. `destroy()`.
- Presence, in the web's awareness fields (`user`; `cursor` with `anchor`/`head` relative
  positions; `lastSelection`): the local selection is published once per intent
  (`session.afterDispatch`) and after each change from elsewhere, while `setFocused(true)` (the
  default). `carets()` lists other clients as `{ clientId, user, anchor,
head }` in ProseMirror positions; `onCarets(listener)` says when to read them again. `showCarets()` keeps the session's decoration
  group "presence" in step with them: a "caret" at each head and a "selection" over each range,
  `attrs` `{ clientId, name, color }`; it returns a function that stops and clears them.

## Tests

`src/binding.test.ts` runs the binding against y-tiptap's real sync and undo plugins on a second
Y.Doc (`test/tiptap.ts`: an object with the parts of an EditorView they use, no DOM), over the
Markdown fixtures, and keeps Plume's reference view (`@lydie/plume/testing`) in step. A second Plume session with `exhaustive: true`, driven by the same edits, must leave the same Yjs document as the fast paths.

## Not built yet

Snapshots and version history, invalid-content reporting (content the schema rejects is deleted,
as y-prosemirror does without `onInvalidContent`). Opening a document converts every element (about 115 ms for 5,000 paragraphs without a JIT).
