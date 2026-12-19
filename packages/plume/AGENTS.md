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
- `new Session({ schema, doc?, ...preset, plugins?, history?, mac? })`: one document being edited.
  - `snapshot()`: the blocks, selection and format a view starts from.
  - `dispatch(intent)`: what the person did, answered with an `Update` (patches, selection, format).
  - `transact(tr)`: a change from elsewhere; subscribers (`subscribe`) get its `Update`.
  - `copy(range?)`, `can(name, args?)`, `state` (the ProseMirror `EditorState`), `blocks`.
  - `setDecorations(group, decorations)`: replaces one named group ("find", "threads",
    "presence") of ranges that are not in the document, given in ProseMirror positions
    (`DecorationSpec`: `id`, `type`, `from`, `to`, `attrs`; `from === to` is a caret). They are
    mapped through every transaction (text typed at an edge stays outside; a range whose text is
    deleted is dropped, a caret stays) and reach the view as `Block.decorations`, in block
    offsets, one piece per block. `decorations` says where each group is now.
- `TextModel`: the document as blocks, and points to positions and back.
- Folding: a container definition's `folded(node)` keeps its content out of the text model. The
  view gets the first `shownWhenFolded(node)` children (none by default; a toggle's line), then
  one atom block of type `"fold"` (a button whose tap is the event `"unfold"`, handled by the
  container's `on.unfold`). Positions inside the hidden content map to the fold block; a
  selection on it selects the container. Unfolding is a transaction like any other: the fold
  block is spliced out and the hidden blocks in.
- `standardPreset(schema)`: block definitions, keymap, commands, input rules.
- `textblockTypeRule`, `wrappingRule`, `markRule`: input rules that run after the text is in the
  document, since the native view has already shown it. A `delete backward character` intent
  right after a rule fired (no transaction between) takes the rule back and leaves the typed text.
- `editNatively(block, from, to, text)`: what a view must show after changing text itself
  (inserted text takes the formatting of the character before it; decorations move as above).
  Adapters follow this rule so plain typing needs no patch.
- Types: `Block`, `Container`, `Decoration`, `DecorationSpec`, `Intent`, `Update`, `Patch`, `Point`, `ViewNode`, `BlockDefinition`.

## Tests

`test/view.ts` is a reference adapter without a text view: it changes text itself, applies patches,
and throws when a patch does not fit what it holds. `expectInStep` (`test/open.ts`) checks that the
view, the engine's incremental model and a model built fresh from the document agree. New
behaviour goes through both; the random-editing test in `src/session.test.ts` runs them over Lydie's
fixture documents.

## Demo

`bun run demo` serves `demo/` on http://localhost:4320: a page that edits through the engine. Its
adapter (`demo/view.ts`) works the way the native ones will. The browser changes text inside one
block by itself and the adapter reports what the text became; everything else is refused and sent
as an intent; patches are applied block by block. There is no `prosemirror-view` in it. The panel
beside the page lists each intent and the patches it was answered with. `window.plume.view.mismatch()`
says whether the screen, the adapter and the engine agree.

## Hosts in another language

`createHost()` (`src/host.ts`) is the engine with strings of JSON in and out and sessions by number.
`bun run bundle` writes it as one plain script, `dist/plume.js`, that sets `globalThis.Plume`; it
runs in JavaScriptCore, QuickJS and Hermes as it is. Besides `open`, `dispatch` and `snapshot`
it has `decorate(id, group, json)` (an array of `DecorationSpec`, answered with an `Update`). `standardSchema` is the schema a host gets when
it sends none.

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

The real adapters (iOS and Rune have proofs; web and Android have none), the Yjs binding, pasting HTML, editing inside tables.
