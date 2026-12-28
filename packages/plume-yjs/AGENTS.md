# AGENTS.md - @lydie/plume-yjs

Binds a Y.XmlFragment to a Plume `Session`, so a native editor edits the same Yjs document as the
web editor (TipTap through `@tiptap/y-tiptap`), live. No view, no DOM, no Node. Licence: MIT.

## May depend on

`@lydie/plume`, `yjs`, `lib0`, `prosemirror-model`, `-state`, `-transform`. Never
`prosemirror-view` or TipTap at runtime. `@tiptap/y-tiptap` and `y-protocols`
in tests only. Nothing of Lydie's, tests included.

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
- Nothing the schema has no place for is ever deleted or written over by a host's session.
  y-prosemirror deletes such content, and the deletion reaches everyone. With
  `onUnsupported` the binding leaves it out of the session and says so, at open and whenever it
  arrives; the session is read-only from that moment (`src/unsupported.ts` finds what conversion
  passes over in silence: attributes). `collaborate` without it behaves as the web does.
- **An empty or half-loaded copy never writes over shared content.** An empty page is written unless the fragment
  has no children: then nothing has arrived, and the empty line on screen is the schema's own. With children, the
  page showed them, so an empty one is the person's doing and is written as the deletion it is. Yjs keeps the
  rest: a deletion names the items this replica has, so what has not arrived yet cannot be deleted by it.
  y-prosemirror, and so the web editor, never writes a first change that empties a page (`ySyncPlugin`).
- The host (`src/host.ts`) runs in a bare JavaScriptCore: nothing it reaches may need a global
  beyond "Required globals", a timer included. `bun run smoke:jsc` is the check.
- `src/globals.ts` is imported before anything that imports yjs, as a side-effect import (the
  formatter sorts the others). A file that imports yjs beside the host starts with it too.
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

## The host (`@lydie/plume-yjs/host`)

`createCollabHost({ schema, preset })`: @lydie/plume's `createHost` (strings of JSON, pages by
number; `open` still opens plain ones) plus pages bound to a replica Y.Doc. Only base64 Yjs and
awareness updates cross to the document's owner, which holds the connection.

- `openYjs(config)`: `{ state?, updates?, version? (1 | 2), fragment? ("default"), user? ({ name, color }),
mac?, editable?, focused? (false), first?, placeholder? }` → `{ id, ...snapshot, ...output }`.
- Every answer about such a page carries `yjs: string[]` and `awareness: string[]` (this side's
  updates since the last answer, V1), `editable`, `reason` (what the schema has no place for, or
  null) and `gap` (an update builds on one that never arrived). `onUpdate(id, base64)` and
  `onAwareness(id, base64)` can be set to get the same updates by callback instead.
- `updates` are V1 updates as they were stored, applied after `state` as one change. An app that
  keeps a page as such a log can open it here before (or without) loading it itself: encoding a
  loaded page again costs about what Yjs takes to load it.
- `first`, `more(id, count?)`, `find(id, json)`, `quote(id, range?)`: @lydie/plume's.
- `applyUpdate(id, base64)`, `applyUpdates(id, jsonArray)`, `applyAwareness(id, base64)`: one
  Update for the view, however much changed. What came in is never sent back.
- `setFocused(id, focused)`: a caret is published only while editing. `tick(id, now?)`: every 10
  seconds or so; it renews this client's presence, which others drop after 30.
- `state(id, vector?)`, `stateVector(id)`: for resyncing. `checkYjs(config)` → `{ ok }` or
  `{ ok: false, reason }`; `openYjs` makes the same check itself, so an app need not ask first. `close(id)` → the last output, with the
  awareness update that says this person left.
- `changes(id)` is null for these pages: the server makes their Markdown.

The preset's schema must be the one the document was written with; with another, a page that has something
it lacks opens read-only. An app with two kinds of page makes a host for each.

### Required globals

- `crypto.getRandomValues(typedArray)`, from the embedder: secure random bytes, filled in place
  (over the array's bytes, not its elements) and the array returned. `openYjs` and `checkYjs`
  throw without it; there is no fallback to `Math.random`, since two clients with one id corrupt a
  document. It may be set after the script is evaluated, before the first `openYjs`.
- Nothing else beyond the language. The bundle brings base64 (native on `Uint8Array` where the
  engine has it) and defines `TextEncoder` and `TextDecoder` if there are none. lib0's own fallback for the
  latter reads a character at a time, 40% of the time Yjs takes to load a page without a JIT.

## Tests

The suites (`test/binding-suite.ts`, `test/host-suite.ts`) take a schema, a preset and documents: `src/` runs
them on Plume's own, `packages/plume-lydie` on Lydie's. The first runs the binding against y-tiptap's real sync and undo plugins on a second
Y.Doc (`test/tiptap.ts`, no DOM), with Plume's reference view in
step; an `exhaustive` session driven by the same edits must leave the same Yjs document.
The second drives the host through JSON as an embedder does (`test/exchange.ts`).

- `bun run smoke:jsc`: the bundled host in macOS's `jsc`, compilers off, every other global taken
  away: random edits both ways, batches, and the error without randomness.
- `bun run bench`: opening 5,000 paragraphs and a keystroke there, beside the plain host.
- Random edits leave undo out: Yjs's `UndoManager` (`redoItem`) can bring text back between
  neighbours in the wrong order, and replicas then place it differently. The web has it too.

## Known, not decided

- **A page that did not fit the schema for a moment stays read-only until it is opened again.** Changing a block's kind is
  a deletion and an insertion in Yjs. When the insertion builds on someone's update that has not come yet, only the
  deletion takes effect, and a cell, column or item is empty until the rest is here (`gap` is true meanwhile). Among
  26,892 made-up rooms of real actions, each person's updates in order, 124 ended read-only, and 117 of those pages were
  fine once everything had arrived. Mostly: one person turns a line into something else while another types in it.
  Not to judge a page during a `gap`, and to lift the read-only state when it fits again, would lose nothing.
  Deleting what does not fit, as y-prosemirror does, would lose text that is only late.

## Left out on purpose

- Snapshots and version history (y-prosemirror's `snapshot` rendering): the server keeps a page's
  versions as Markdown and restores them itself, so no client renders one from Yjs.
- Converting only what is on screen: of the time to open a page two thirds are Yjs reading it, which
  has to be whole, and an unread element could not be checked for what the schema lacks.
