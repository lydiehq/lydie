# Conformance recordings

What a person does in an editor, step by step, and what the view must hold after each step. Every
adapter replays these files against its own native view: the iOS proof, Rune, the demo
(`demo/replay.ts`) and plume-web (`packages/plume-web/src/conformance.test.ts`, which compares
prosemirror-view's document and selection with the engine's for the scripts it can drive).

The files are generated: `bun run conformance` runs the scripts in
`test/conformance-scripts.ts` through a Session and the reference view (`test/view.ts`) and
writes one file per script. `src/conformance.test.ts` records them again and fails when a file
differs, so a change to the engine that changes what a view gets is seen, and the files are
written again in the same change. Do not edit them by hand.

A recording is a specification. `bun run conformance --differing` names those that would change: account
for each before writing them. A changed expectation is reviewed apart from the code that needs it, and says why the old
one was wrong. Never record everything again to make code pass.

## A file

```jsonc
{
  "name": "a bullet list from '- ', Return to the next item, Return twice to leave it",
  "schema": "standard", // here always standardSchema and the standard definition; an app's own
  // recordings name its schemas (Lydie's are in packages/plume-lydie/conformance)
  // the preset's options besides { mac: true }, such as "tables": "grid"
  "preset": {},
  "doc": { "type": "doc", "content": [] }, // the document the session opens with
  "start": { "blocks": [], "selection": {}, "format": {}, "composing": null },
  "steps": [{ "do": "type", "text": "- one", "expect": {/* see below */} }],
}
```

A file with `open` (`{ "placeholder": "…" }`) has those options added to `open`'s config as well.

The session for a file is opened with the schema's preset, the file's `preset` options, `mac:
true`, and `htmlClipboard` from `@lydie/plume/html` for HTML pastes. On a host: a bundle
whose `createHost({ schema, preset })` gets that preset, `open` with `{ doc, mac: true }`.

A file with `assumed` says there what of its input is a guess: nobody has seen a keyboard or a browser send it so. What the
engine makes of it is held like any other. `native/ios/README.md`, "Try by hand", has them for a person with a phone; once one is
seen, `assumed` goes, or the steps change to what the phone does.

### Keys

Block and container keys are written as ordinals, `k1`, `k2`, …, given in the order a view first
holds them: after `start` and after every step, walk the blocks in order and, for each block,
its containers outermost first and then the block itself; a key not seen before gets the next
ordinal. A harness builds the same table from the keys its engine gives it, the same way, and
uses it both ways: to turn `k5` in a step into its own key, and its own keys into ordinals before
comparing. An engine that gives keys in another order still passes, as long as it gives them
consistently.

### Blocks

`expect.blocks` (and `start.blocks`) is the whole list of view blocks, in order. A block is the
protocol's `Block` (`src/types.ts`) with its keys as ordinals, or, when it is exactly what the
previous expectation (or `start`) had for that id, just the id as a string.

## Replaying a step

Each step is something the person does at the adapter's level. Send it the way the adapter sends
it, apply what the engine answers to the native view, then compare.

- `{ "do": "type", "text": "abc" }`: type each code point at the current selection, one at a
  time, as the keyboard would. Where the selection is a caret or a range inside one text block,
  and no blocks or cells are selected, the view changes its own text and sends
  `{ type: "edit", from, to, text, applied: true }` (with the marks rule of `editNatively`);
  otherwise it sends `edit` with `applied: false`, `from` the selection's anchor and `to` its head.
- `{ "do": "compose", "text": "# " }`: the same, each `edit` with `composing: true`, then
  `{ type: "compositionEnd" }`.
- `{ "do": "compose", "texts": ["k", "か", "感"] }`: an input method. Each text is shown in place of
  the one before (the marked text), the first at the selection; each change is an `edit` with
  `composing: true`. The last is what it commits, then `compositionEnd`, but not when the
  engine refused the text (`handled: false`, whole blocks selected): then there is no composition to end. An empty last text is a
  composition given up. With `"open": true` it is not committed: the composition goes on through the
  steps that follow, a `remote` among them, and the next `compose` replaces the same marked text,
  wherever that is by then (`composing` in the update before). When a step selected something else, the
  composition is over (`composing` is null) and the next one begins at the selection.
- `{ "do": "wait", "ms": 700 }`: the person does nothing for that long, so that undo starts a new step
  (it groups within 500 ms). A harness sleeps, or moves its clock.
- `{ "do": "replace", "from": p, "to": p, "text": "I'", "selection": { "anchor": p, "head": p } }`:
  the platform replaces text by itself (an autocorrection). The view's own text changes between
  the two points, its selection is then `selection` (offsets in the new text), and it sends
  `{ type: "edit", from, to, text, applied: true, selection }`. A harness makes the native view do
  just that and lets the adapter report it; an adapter that reads the change as another range
  with the same result (the whole word) passes as well. The native selection must be `selection`
  after the answer too.
- `{ "do": "intent", "intent": { … } }`: send the intent as it is, with its ordinals turned into
  keys (`from`, `to`, `anchor`, `head`: points; an `event`'s `key`). The intents are the ones a
  view sends for that action: Return `split`, Shift-Return `lineBreak`, Backspace and Delete
  `delete` with `unit: "character"`, a key the adapter hands over `key`, a tap on a block,
  marker or button `event`, a pasteboard `paste` (`text`, and `html` when the pasteboard had
  some), a selection made by touch or arrows `select` (`blocks: true` from a block's handle). With
  `times`, so many times in a row, compared after the last.
- `{ "do": "remote", "steps": [ … ] }`: a collaborator's change, as ProseMirror steps in JSON.
  Apply it through the adapter's path for changes from elsewhere: on a host, `transact(id,
JSON.stringify(steps))`; on a Session, `session.transact(tr)` with the steps. With `"undoable": false`,
  `transact(id, steps, '{"undoable":false}')`: undo leaves it alone.
- `{ "do": "decorate", "group": "find", "decorations": [ … ] }`: `setDecorations(group,
decorations)` (on a host, `decorate(id, group, json)`). A decoration has ProseMirror positions
  (`from`, `to`), points in blocks (`anchor`, `head`, with ordinals to turn into keys) or a `quote`.
- `{ "do": "decorate", "group": "find", "find": { … } }`: with `find` in place of `decorations`,
  `session.find(find)` (on a host, `find(id, json)`).

Every step's `rev` is the view's current revision.

**Someone else's change during a composition** must not end it. In the composing block, an adapter
changes only the text beside the marked text, and draws what else changed when the composition ends.
When the marked text moves to another block (`composing.block` in the update is not the one it was
in: a wrapped block is a new one), the native composition ends without a `compositionEnd` intent and
the next goes on over the same text there.

## What to compare after a step

`expect` holds:

- `blocks`: compare each native block with its expected block: `kind`, `type`, `text` (UTF-16,
  objects as U+FFFC, line breaks as U+2028), `containers` (type, attributes and `style`, the
  ordinal keys), `lead`, `runs` (ranges and marks), `atoms`, `code`, `view` and `label` of
  objects, and `decorations` (group, type, id, range). A native view that draws from these
  compares what it holds for drawing; the text it shows must equal `text`.
- `selection`: anchor and head as ordinal points, with `blocks: true` or `cells: true` when
  whole blocks or cells are selected; `null` when there is none.
- `format`: the toolbar's `marks` and `block` (the `can` table is not recorded).
- `handled`: what the last update said. `false` after a key means the engine left it to the
  platform; the native view moves itself then, and the expected selection is the engine's,
  unchanged (the recording has no native movement in it).
- `requests`: what the engine asked of the host during the step, in order. A `createSubPage`
  request's `id` is `page1`, `page2`, … in the order a session asks; the script answers with the
  command `respond`.
- `composing`: the composition range as the engine has it, or null.
- `ruled`: the input rule the step ended with, or null (a Backspace next takes it back).
- `find`: only while a find is open: `query`, `count`, `current`, and `at`, a selection in ordinals.

A step with several updates (typing a word, a remote change) is compared after the last one.

## What they cover

`COVERAGE.md` lists every built-in, command, key, step of a chain, rule, event and kind of block of the
definition with the recordings in which it applied (`bun run coverage`). A test fails when something new
is in none; `test/gaps.ts` has the few that no recording can reach, each with its reason.
