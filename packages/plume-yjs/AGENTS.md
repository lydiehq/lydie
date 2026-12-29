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
- **A page that does not fit is locked, not repaired.** Nothing the schema has no place for is ever deleted or written over by a
  host's session; y-prosemirror deletes such content, and the deletion reaches everyone. With `onFit` the
  binding leaves it out of the session and says so, at open and whenever it arrives, and the session is read-only
  until it is told that the page fits (`src/unsupported.ts` finds what conversion passes over in silence:
  attributes). `collaborate` without `onFit` behaves as the web does.
- **A page is not judged while updates are missing.** Missing means that Yjs holds back part of an update: items whose neighbours, parent or
  predecessors by the same client this replica lacks (`doc.store.pendingStructs`), or deletions of items it
  lacks (`pendingDs`). `updatesMissing` reads both, and Yjs clears them when the rest has come. Turning a line into
  something else is a deletion and an insertion, and the insertion may wait while the deletion does not, so a cell is
  empty for a moment. The page is locked meanwhile, without a `reason`, since writing it back would still lose what is
  left out. One that fits in spite of a gap can be edited.
- **The lock lifts as soon as the page fits.** After each Yjs transaction a locked page is asked again, of the fragment and not of the session
  (`misfit`, one verdict for each top-level element until it changes). What this side changed while locked (an undo can
  leave a page unfit) is withheld and goes out when the lock lifts, never before. A page that reading it changed stays locked.
- **A container two edits emptied has a line in the view only** (Plume's `emptyLineOf`): one person turned its only line into something else, another took
  that away. The line is written when someone types in it. The web editor does the same
  (`packages/editor/src/extensions/shared-content.ts`). Web apps up to v2.0.0-alpha.14 delete such a container, and anything
  else they cannot place, for everyone as soon as they show it; the phone then follows.
- **What the writer holds is what a reader builds.** Yjs stores no null, so a null in an attribute with another default
  becomes that default (Plume's `nullsAsDefaults`). A property test over the schema holds every value to it.
- **Two texts side by side in a line stay two** (`writeSeam`), whatever else changes on the page. Two people who begin to type in one empty line leave one each. y-prosemirror has the
  second one's writer join them and joins them itself with the next letter: their caret is in a text that is gone, and what is typed meanwhile is
  lost or there twice. A letter goes into the text it is in, on the seam into the one before. The containers' nodes in the mapping are set with it.
- **Where a caret goes when someone else writes at it: it stays, and their text comes after it.** Before it, it moves along; so it is too in an empty
  line (`RelativePosition` with `assoc` -1 on the element). Never inside a character: then to its end (Plume's `selectingCharacters`).
- **A caret whose line is gone stays where the line was** (Plume's `caretWhereLineWas`): never in another line that says the same, unless that line came with the very change. Deleted items keep their neighbours in Yjs, which say where it was.
- **A block that is still on the page keeps its Yjs item** (`src/kept-blocks.ts`, before `updateYFragment` writes what blocks say): never by what they say. What had to be written again is noted, and what someone types in the old line
  is carried over (`LateLetters`). The web editor has the same file. `test/kept-text.ts` is the test to run after any change to how the page is saved.
- **Selected blocks, cells and nodes are held by their elements** (Plume's `holdSelection`, `src/tree.ts`): y-tiptap knows only its own kinds of selection, makes text of the others, and
  selects the next node when a selected one was deleted. Whatever shows the page again (`showChange`, and `show` for `settle` and `rerender`) selects through `restoreHeld`; a new path does too.
- **An error in the middle of a change stays there** (Plume's `safely`): Yjs would leave the change open or half done, and what is typed is not sent from then on. It costs the
  caret its place, or has the page read or written once more; a page that still cannot be shown is locked, and unlocked only once it is shown (`settle`). `src/errors.test.ts` plants one at every place there is.
- A top-level node that is on the page twice as one object is found by its place (`isTwin`). Commands that repeat content put in new nodes
  (Plume's `copyOf`): y-tiptap has no such check, and loses what someone else types in one of the two meanwhile.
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
  updates since the last answer, V1), `editable`, `reason` (what the schema has no place for, while it has none, or
  null), `code` (the same for a program, `LockCode`) and `gap` (an update builds on one that never arrived). `onUpdate(id, base64)` and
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
  `{ ok: false, reason, code }`; `openYjs` makes the same check itself, so an app need not ask first. `close(id)` → the last output, with the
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
- `bun scripts/yjs-undo-order.ts`: Yjs alone puts an undone line back in another order for everyone else (yjs#857).
- Random edits leave undo out: Yjs's `UndoManager` (`redoItem`) can bring text back between
  neighbours in the wrong order, and replicas then place it differently. The web has it too.

## Left out on purpose

- Snapshots and version history (y-prosemirror's `snapshot` rendering): the server keeps a page's
  versions as Markdown and restores them itself, so no client renders one from Yjs.
- Converting only what is on screen: of the time to open a page two thirds are Yjs reading it, which
  has to be whole, and an unread element could not be checked for what the schema lacks.
