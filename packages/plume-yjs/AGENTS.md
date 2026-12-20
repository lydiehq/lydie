# AGENTS.md - @lydie/plume-yjs

Binds a Y.XmlFragment to a Plume `Session`, so a native editor edits the same Yjs document as the
web editor (TipTap through `@tiptap/y-tiptap`), live. No view, no DOM, no Node. Licence: MIT.

## May depend on

`@lydie/plume`, `yjs`, `lib0`, `prosemirror-model`, `-state`, `-transform`. Never
`prosemirror-view` or TipTap at runtime. `@tiptap/y-tiptap`, `y-protocols` and `@lydie/markdown`
in tests only.

## Rules

- The Yjs layout is y-prosemirror's, by its own code: `src/y-tiptap` is the view-free part of
  `@tiptap/y-tiptap`, vendored because its only entry point loads `prosemirror-view`. Do not
  rewrite it; update it from upstream (`src/y-tiptap/README.md`).
- The binding does what y-prosemirror's sync, undo and cursor plugins do, minus snapshots; where
  it differs it says why.
- A remote change is one `session.transact` that keeps unchanged nodes as the same objects, so
  Plume keeps their blocks. It is neither written back nor added to undo.
- Only the top-level children a change touched are converted, both ways: a local transaction
  that changed top-level children in place (found by node identity) updates only their
  elements, a remote one rebuilds only the top-level elements its events are in. Anything else
  takes y-prosemirror's whole-fragment path. `exhaustive: true` turns the fast paths off, for
  comparing.
- The binding writes Yjs from its plugin's state `apply`: code that looks ahead at a state
  builds it without plugins (Plume's `stateAfter`), or that state would be written.
- Undo is a `Y.UndoManager` over this binding's writes; the session runs with `history: false`
  and the binding's `undo`. An input rule's transaction starts a new undo step, as TipTap's
  Collaboration does.

## Public API (`src/index.ts`)

- `collaborate(config, fragment, options?)`: a `Session` over the fragment with the binding's
  plugin, undo and redo; `{ session, binding }`. `options.carets` draws the other people.
- `new YBinding(fragment, { awareness?, user?, protectedNodes?, exhaustive? })`, for a host that
  builds the session itself: `initialDoc(schema)`, `plugin`, `commands`, `keymap`,
  `attach(session)`, `destroy()`.
- Presence in the web's awareness fields (`user`, `cursor`): the local selection is published
  once per intent and after changes from elsewhere while focused (`setFocused`). `carets()` and
  `onCarets(listener)` give the others; `showCarets()` keeps the session's decoration group
  "presence" in step (a "caret" at each head, a "selection" over each range, `attrs`
  `{ clientId, name, color }`) and returns a function that stops it.

## Tests

`src/binding.test.ts` runs the binding against y-tiptap's real sync and undo plugins on a second
Y.Doc (`test/tiptap.ts`, no DOM), over @lydie/markdown's fixtures, with Plume's reference view in
step; an `exhaustive` session driven by the same edits must leave the same Yjs document.

## Not built yet

Snapshots and version history; reporting invalid content (content the schema rejects is
deleted, as y-prosemirror does without `onInvalidContent`). Opening converts every element.
