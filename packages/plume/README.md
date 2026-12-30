# Plume

Plume edits rich text in native text views. It keeps ProseMirror's document model, transactions,
commands, history and input rules, and replaces `prosemirror-view` with a text model and a small
protocol, so a UITextView, an Android EditText or a Rust text widget can be the editor. It has no
DOM and no Node APIs: the engine is plain JavaScript that runs in JavaScriptCore, Hermes and QuickJS.

An app describes its blocks, keys, commands and Markdown shortcuts as one JSON document, and Plume
supplies the behaviour from a fixed set of built-ins, so the same definition runs on every surface.

Plume was made for [Lydie](https://lydie.co) and is MIT licensed.

## How it fits together

```
  ProseMirror state ── Session ── protocol (JSON) ── adapter ── native text view
  (schema, commands,   (text model,   (blocks, intents,   (iOS, Rune, the
   history, rules)      keys, rules)   patches)            web, a test view)
```

- The **engine** (`Session`) holds the ProseMirror state and a text model: the document as a flat
  list of blocks, each a run of text with marks inside a chain of containers (lists, quotes,
  callouts, table cells).
- The **protocol** (`src/types.ts`) is plain JSON. A view gets blocks and sends intents: an edit
  it already made, a key, a selection, a paste, a command. The answer is an `Update`: patches to
  the blocks, the selection and the toolbar's state. Offsets are UTF-16 units inside one block.
- An **adapter** draws the blocks in a native text view. Typing inside a block stays native; the
  engine only corrects the view when it disagrees.
- A **definition** is the behaviour as data: schema, block definitions, input rules, commands and keys
  (`SPEC.md`). `loadDefinition` makes it the `Preset` a session takes. `standardPreset(schema)` is the one
  that comes with Plume, for the node names of TipTap's StarterKit.

## A session

```ts
import { Session, standardPreset, standardSchema as schema } from "@lydie/plume";

const paragraph = { type: "paragraph", content: [{ type: "text", text: "Hello" }] };
const session = new Session({
  ...standardPreset(schema, { mac: true }),
  schema,
  doc: { type: "doc", content: [paragraph] },
  mac: true,
});
const { blocks, rev } = session.snapshot();
const first = blocks[0]!.key;
const at = { block: first, offset: 5 };
session.dispatch({ type: "select", anchor: at, head: at, rev });

// The view typed " world" itself and says so; nothing comes back to redraw.
const update = session.dispatch({
  type: "edit",
  from: at,
  to: at,
  text: " world",
  applied: true,
  rev,
});
console.log(update.patches.length, session.state.doc.textContent); // 0 "Hello world"
```

## Blocks of your own

A definition is JSON, so it can be written by hand, kept in a file or made by a program. Here with
the standard one as a start:

```ts
import { loadDefinition, standardDefinition } from "@lydie/plume";
import { parseDefinition } from "@lydie/plume/definition";

const standard = standardDefinition();
const definition = parseDefinition({
  ...standard,
  name: "notes",
  schema: {
    ...standard.schema,
    nodes: [...standard.schema.nodes, { name: "note", group: "block", content: "block+" }],
  },
  blocks: { ...standard.blocks, note: { tier: "container", style: { fill: "info" } } },
  rules: [...standard.rules, { name: "note", kind: "wrap", match: "^!!\\s$", node: "note" }],
  commands: { ...standard.commands, note: [{ do: "toggleWrap", node: "note" }] },
});
const { schema, preset } = loadDefinition(definition);
```

`parseDefinition` checks a document from elsewhere (with Zod, in an entry of its own that a bundle can leave
out) and throws a `PlumeDefinitionError` that lists every problem with its path. `SPEC.md` has the whole
format and every built-in, `definitions/standard.json` a complete example, `definitions/schema.json` the JSON
Schema for an editor or another language.

## A host in another language

`bun run bundle` writes `dist/plume.js`, one script that sets `globalThis.Plume`. A native app
loads it into its JavaScript engine and talks to it in strings:

```js
const host = Plume.createHost();
const opened = JSON.parse(host.open(JSON.stringify({ doc: null, mac: true })));
const update = JSON.parse(
  host.dispatch(opened.id, JSON.stringify({ type: "key", key: "Mod-b", rev: opened.rev })),
);
// update.handled is true and update.format.marks is ["bold"]: typing now types bold.
// Apply update.patches to the view and put its caret at update.selection.
host.close(opened.id);
```

An app with its own schema builds its own bundle and passes `{ schema, preset }` to `createHost`.
Besides `open`, `dispatch`, `snapshot` and `close`, a host has `decorate(id, group, json)`,
`find(id, json)`, `more(id, count?)`, `quote(id, range?)`, `transact(id, steps)` (ProseMirror
steps from elsewhere), `changes(id)` (what to save) and `copy(id, range?)` (`{ text, fragment, html }` for the pasteboard). `open` with `editable: false`
is a page to read: it selects and copies, and refuses whatever would change the document. Each Update's `requests` is for
the host to act on.

## Writing an adapter

An adapter draws `Block`s (`src/types.ts`) in a native text view and sends `Intent`s. Everything
it receives is plain JSON; offsets are UTF-16 code units inside one block. The conformance
recordings (`conformance/README.md`) are the test an adapter passes; `native/ios/README.md` is
what the iOS adapter learned on the way. `native/ANDROID.md` has the whole contract as that adapter
keeps it, in order, with what Android has for each part.

**Typing stays native.** Inside one text block the view changes its own text and sends an `edit`
with `applied: true`; the engine answers with no patch when the view shows what it would.
`editNatively(block, from, to, text, marks?)` is what the view must hold afterwards: inserted
text takes the formatting of the character before it, except text typed where the view just
deleted text (an `edit` with empty `text`, the caret not moved since), which takes the deleted
text's marks. Across blocks, or with blocks or cells selected, the view sends `edit` with
`applied: false` and waits for the patches. (`applied: true` there is put back.) When an input rule fires, the
Update's `ruled` names it: the next Backspace (`delete` backward) takes the rule back and leaves
what was typed.

After an edit the view applied itself, its own selection is the truth. The engine takes the caret
to be at the end of the inserted text; where it is not (an autocorrection "im" → "I'm" that
narrows to "i" → "I'" with the caret after the "m", a word corrected away from the caret), the
`edit` must say where it is in `selection`, or the engine's caret and the next typed letter land
mid-word. In turn the adapter moves its caret from the answer only when the engine changed
text (`patches` or `reset`): with none, the native selection stays as it is.

**Keys an adapter sends.** Native caret movement stays the default; these go to the engine as
`key` intents, and when the answer is `handled: false` the view moves natively:

- Escape.
- While `selection.blocks` or `selection.cells` is set: every key, and typed text as `edit` with
  `applied: false`. The view tints the blocks or cells and shows no caret.
- ArrowDown on a block's last line, ArrowRight at its end: when the next block is a `fold`
  block, or when this block is code (`code: true`) or a selected object and is the last of its
  container (the engine adds a line below it).
- ArrowDown with the caret at the very end of a code block, wherever the block is: the web's
  code block takes it to the start of the next block (or out of the code at the document's end).
- ArrowUp on a block's first line, ArrowLeft at its start: when the previous block is a `fold`
  block.
- In a cell (a block with a container whose `style.cell` is set): Tab and Shift-Tab, ArrowUp on
  the first line and ArrowDown on the last (with or without Shift), Shift-ArrowLeft at the start
  and Shift-ArrowRight at the end, Return.
- Return, Shift-Return, Backspace and Delete at a block's edge are the intents `split`,
  `lineBreak` and `delete`; shortcuts with a modifier, and Tab, are `key`s.

**Selections.** A `SelectionRange` with `blocks: true` covers whole blocks (a block's handle
sends `select` with `blocks: true`); with `cells: true`, the cells of a grid in the rectangle
from the anchor's cell to the head's (anchor at the start of its cell, head at the end of its). A text selection from outside a grid table into one of its cells comes back widened
over the whole table.

**Images.** An image, and an embed of an image file (the built-in view `fileEmbed`), has the
view `{ kind: "image", src, alt? }`. `src` is as the page has it, so the adapter finds the file a
name stands for. `alt` leaves out a width or alignment written after it (`A cat|right|300`),
which are still in the block's `attrs` (`alt`, an embed's `alias`).

**Folds.** A folded container shows its first `shownWhenFolded` children and then one atom block
of type `"fold"`, a button whose tap is the `event` intent `"unfold"`. What it hides is not in the
view at all. `style.fold` ("open" or "closed") on a container says to draw a marker; its tap is the
event `"toggle"`, as a task's checkbox is. Draw by `style.fold`, not by the node's attributes: a
find opens a fold in the view alone, and so does a reader (`editable: false`), whose taps change
no document, and the caret of someone who just made the container closed. A selection that ends at offset 1 of a fold's row covers the whole container, at
offset 0 none of it. When the caret is in what a fold hides (the callout around it was folded), a
key that would change the text selects the container instead.

**Find.** `find` (on a host `find(id, json)`) takes `{ query }`, `{ step: 1 | -1 }` and
`{ close: true, select? }`. The matches come as decorations of the group "find", the current one
with `attrs.current`, and follow every edit; `Update.find` has the count, which one is current, and
where it is, to scroll to. Close with `select` to leave the match selected.

**Decorations.** The groups and types are listed at `Decoration` in `src/types.ts`. A host sets a
group with `setDecorations` (`decorate`) by ProseMirror positions, by points (`anchor`, `head`), or
by a `quote` with the text around it, which is how comments are kept; those that are nowhere are
named in `Update.unplaced`. `quote(range?)` makes one from the selection. A `placeholder` given to
the session puts a decoration on the empty line the caret is in, and `highlightCode(preset,
highlight)` colours code as the group "syntax" with the app's own highlighter.

**Opening a long page.** Open with `first: 60` and the snapshot has about so many blocks and `more:
true`. Draw them, then call `more(count?)` until an Update comes without `more`. Any other Update
before that brings all the rest, so nothing has to wait.

**Grids.** With `tables: "grid"` a table arrives as containers: each block in a cell has the
table (`style.grid`: `columns`, and `widths` in points or null), the row (`style.row`) and the
cell (`style.cell`: `row`, `column`, `rowspan`, `colspan`, `header`, `align`, `width`). Lay a
table's blocks out as a grid, the blocks of each cell stacked in it; they arrive row by row,
cells left to right. A cell's `column` counts the cells before it in its row: a cell spanning
rows above pushes it on, which the adapter places (Markdown tables have no row spans). An
adapter that cannot draw grids opens with `tables: "object"` and edits cells through the
table's `editCell` event.

**Requests.** `Update.requests` are what only the app can do: `openLink` (a node to
follow) and `host` requests by name (`editLink`, `createSubPage`). One with an `id` waits for the
command `respond` with `{ id, value }`.

The Rune proof (`native/rune`, a Rust `TextEdit` with the bundle in QuickJS; build it with
`CARGO_TARGET_DIR=~/Library/Caches/plume-rune-target`, the build is several GB) learned: Rune
reports that the text changed, not what changed, so the adapter keeps the text it last agreed on
and reads the edit from the difference; only keys can be taken before Rune acts
(`on_input_key`), so typed and input-method text is reported after; offsets are UTF-8 bytes
there and UTF-16 here.

## What exists

- The engine and its built-ins: lists, quotes, toggles and folding containers, block selection, turning
  blocks into others, code blocks, and tables, as one object or a grid of cells (with cells copied and pasted
  as prosemirror-tables does).
- The standard definition, for StarterKit's nodes with task lists, highlight and tables.
- `Session.changes()`: the top-level blocks that changed since the host last asked, so a host
  saves only those.
- `@lydie/plume-web`: the same preset inside `prosemirror-view`, so the web and the phone behave
  the same. Its demo (`?pair`) shows a native-like adapter and prosemirror-view editing one
  document through Yjs.
- Conformance recordings (`conformance/`): scripts of what a person does, with what the view
  must hold after each step, for every adapter to replay.
- `@lydie/plume-yjs`: collaboration, a Yjs binding in y-prosemirror's layout, and a host
  (`@lydie/plume-yjs/host`) that keeps a replica of the page's Y.Doc beside the engine and
  trades base64 updates with the app that holds the connection.
- `@lydie/plume/html`: reading and writing clipboard HTML without a DOM, tested with what Word,
  Word on the web, Google Docs and Sheets, Notion, Apple Notes, GitHub and Chrome put there.
  An app's own blocks go as its definition says (`html`), so one copied on a phone is the same on the web.
- Proofs of adapters: iOS (`native/ios`, one UITextView on TextKit 2) and Rune (`native/rune`, a
  Rust text widget with QuickJS).

## What does not exist yet

- Finished adapters. iOS and Rune are proofs and Android has none. Rune draws neither grids nor
  checkboxes, callouts or deep nesting.
- Reading a long document in steps. The view can take its first blocks alone, but the ProseMirror
  document is still made whole first, about half the time to open a page without Yjs.
- Saving in time proportional to the change alone. With `changes()` a save no longer converts
  every block, but it still passes over every top-level block once.
- A repository and a package name of its own. Plume lives in Lydie's for now.

## Running it

From `packages/plume`:

- `bun run demo`: a page on http://localhost:4320 that edits through the engine with a small
  adapter of its own instead of `prosemirror-view`, and lists each intent and its patches.
- `bun run bench`: timings for typing and opening on long documents, also without a JIT, which
  is how phones run it.
- `bun run test`: the tests. A reference view (`test/view.ts`) checks after every step that the
  view, the engine and a model built fresh from the document agree.
- `bun run bundle`: `dist/plume.js` for native hosts.
- `bun run definitions`: writes `definitions/`, the standard definition and the JSON Schema.
- `bun run coverage`: what the recordings cover of the definition (`conformance/COVERAGE.md`).
- `bun run upstream`: what is newer than the pinned ProseMirror and Yjs libraries (asks the network).
- `bun run conformance`: records the conformance scripts into `conformance/*.json`, which every
  adapter replays (`conformance/README.md`); `bun demo/replay.ts` replays them through the demo.

`AGENTS.md` has the rules the code follows; `DESIGN-nested.md` why tables are grids of blocks.
