# PlumeKit and its proof

`Sources/PlumeKit` is Plume's iOS adapter: one `UITextView` on TextKit 2 holding the whole
document, blocks separated by `"\n"`, and the engine bundle in a JavaScriptCore context on the
main thread. Lydie's phone app wraps it in an Expo module (`apps/mobile/modules/plume`).
`Sources/Proof` is a small app around it, built without an Xcode project.

```sh
SIMULATOR=<udid> ./build.sh                  # the standard schema's sample document
SIMULATOR=<udid> ./build.sh -lydie [-end]    # a page of Lydie's nodes (-end: scrolled to its end)
SIMULATOR=<udid> ./build.sh -selftest        # both schemas; prints the result as JSON
SIMCTL_CHILD_JSC_useJIT=false SIMULATOR=<udid> ./build.sh -selftest -long   # timings, 5,000+ blocks
```

`SIMULATOR` defaults to `booted`, which is ambiguous when more than one simulator runs. Nothing
here opens the Simulator window. Screenshots: `xcrun simctl io <udid> screenshot <file>`; dark
mode and text size: `xcrun simctl ui <udid> appearance dark`, `... content_size accessibility-medium`
(set them back afterwards).

## Files

- `Editor.swift`: the adapter. Intents out, patches in, the text view's own edits reported.
- `Native.swift`: `editNatively`, the engine's rule for what the view holds after editing
  text itself. Keep it in step with `src/patch.ts`.
- `Style.swift`: fonts (Dynamic Type through `UIFontMetrics`), paragraph styles, container geometry.
- `Decorations.swift`: everything laid over the text (markers, bars, callout fills, objects,
  other people's carets).
- `Objects.swift`: attachments and the views drawn for them.
- `TextView.swift`: the `UITextView` subclass: undo, hardware keys, the edit menu.

## What an adapter author must know

- **The text storage reports wider edits than happened.** When it fixes attributes beside an edit,
  typing at the end of a line arrives as `"x\n"` replacing `"\n"`. Narrow the change against the
  text the adapter holds before deciding whether it stayed inside one block.
- **Backspace at the very start of the text asks no delegate.** `shouldChangeTextIn` is not called,
  so the subclass overrides `deleteBackward`.
- **Never change attributes under marked text.** Some keyboards end the composition when you do;
  those patches wait for it to end.
- **Follow `editNatively` exactly.** Inserted text takes the formatting of the character before
  it, except text typed where the view just deleted text (caret not moved since), which takes the
  deleted text's marks. Text typed strictly inside a decoration's range takes its background. The
  typing attributes carry all of this, and the held block is updated by the same rule, so plain
  typing needs no patch.
- **Attachment view providers are never used.** `UITextView` on TextKit 2 asks an
  `NSTextAttachment` for an image, never for a view provider. That held whether
  `viewProvider(for:location:textContainer:)` was overridden, `usesTextAttachmentView`
  overridden, or a provider class registered for the attachment's file type. So attachments
  keep their space (`attachmentBounds`) and draw nothing (`image(for:)` returns nil). Their views
  are laid over that space from `NSTextLayoutFragment.frameForTextAttachment(at:)` in the same
  pass that places markers, which runs after the text view's own layout and on scroll.
- **UIKit owns the layout manager's delegate** (`_UITextKit2LayoutController`), so custom layout
  fragments are out too; fills and bars are views as well.
- **Swift property initialisers don't run for `UITextView(usingTextLayoutManager:)`.** It creates
  the subclass through an initialiser that skips them. Stored properties with initial values are
  zeroed memory, and the first access crashes with SIGSEGV and no crash report. Only optionals and
  `lazy` properties are safe in the subclass.
- **`closestPosition(to:)` is wrong during layout.** Called from inside the text view's
  `layoutSubviews` it answered the end of the document. Find the first fragment on screen from
  `textViewportLayoutController.viewportRange` and enumerate backwards instead.
- **Setting the selection is expensive.** Programmatic `selectedRange` costs 8–10 ms in the
  simulator whatever the document's size: UIKit syncs the keyboard's state, tokenizer included.
  Don't set it when it is already right.
- **The undo manager is the engine's.** The text view's `undoManager` is replaced by one that
  registers nothing and sends the engine's undo and redo. Shake, Cmd-Z and the three-finger
  gestures all go through it.

- **Keys.** UIKit gives no way to construct a hardware key press. `pressesBegan` names the key
  (`TextView.name`), and `PlumeEditor.hardwareKey` decides, by "Keys an adapter sends" in
  `packages/plume/AGENTS.md`, whether it goes to the engine; the self-test calls `hardwareKey`.
  Selected blocks (`selection.blocks`) get a tint view and a clear tint colour, so UIKit draws
  neither caret nor highlight. The text view still holds their range, which `syncSelection` does
  not read back as a new selection.
- **Table cells** are edited in a sheet (`CellEditor`): a tap on the grid finds the row and column,
  and Done sends the table's `editCell` event with plain text.
- **In an app, ask for results rather than events while a view leaves.** Events from a native view
  that is being removed never reach React Native, so the Expo wrapper's `flush` returns the
  document instead.

- **The engine never ends the app.** A call that throws answers an update that changes nothing,
  and the message goes to `PlumeEditor.onError`. The next intent finds out whether the engine is
  still in step (if not, it sends the whole document).
- **Typing ahead is read from the text before the caret.** An unfinished `[[query` or `/query`
  (at a block's start or after a space) goes to `onTypeahead`. The host shows a list, and
  `complete(_:command:args:)` replaces the typed range: it selects the range, then
  `insertWikiLink` replaces it, or the range is deleted and a block command runs.
- **`placeholder`** is drawn over the first line of an empty page (one empty paragraph), which has
  no layout fragment to place it by.

## Working with the simulator headlessly

- **`simctl` processes can outlive you.** `xcrun simctl launch --wait-for-debugger` left without a
  debugger, or a `terminate` aimed at it, stays alive and blocks every later `install` on that
  device: `build.sh` hangs at install. Look for them with `ps -A | grep simctl` and kill them, then
  the app process (`pkill -9 -f PlumeProof.app/PlumeProof`).
- **Attaching lldb is not headless.** It may wait on a debugger authorisation dialog.
- **To see why the app dies at launch,** read its console instead:
  `xcrun simctl launch --console-pty --terminate-running-process <udid> co.lydie.plume.proof > out.txt &`,
  then kill it after a few seconds. `log show` on the simulator is slow, and macOS has no `timeout`.

## Editing inside a table

The first version is option 1 below (`editCell` in `src/preset.ts`). The rest stays as written.

A table is an atom-tier block. The text model gives it offsets 0 and 1 only: `toPos` answers the
positions before and after the table, and `toPoint` maps every position inside it to
`{ block: table, offset: 0 }`. An `edit`, `select` or `delete` therefore cannot name a cell, and
the grid drawn from `view.props.rows` is read-only. Three ways to change that:

1. **A cell event (no protocol change).** The table's block definition gets `on.editCell`, which
   receives `{ node, pos, payload: { row, column, text } }` through the existing `event` intent
   and replaces that cell's paragraph with the text. The adapter opens a sheet with a plain
   text view for the cell and sends one event on commit.
   - For: it fits the protocol as it is and is a few lines in the preset; one undo step per
     commit; the view stays a grid.
   - Against: plain text only (marks, links and inline objects in the cell are lost or must be
     carried in the payload); no caret, input rules, keys or composition inside the cell;
     collaborators see the cell change only on commit, and a concurrent change to the same cell
     is overwritten.
2. **The table as a container of cell blocks with a layout hint.** `table`, `tableRow` and the
   cells become containers. Each cell's paragraph is an ordinary text block, and its containers
   carry `style.cell: { row, column, header, colspan, rowspan, align, width }`, like `column`
   carries `{ index, width }`.
   - For: cells are edited like any text, with marks, keys, decorations, presence and
     composition, through the protocol that exists.
   - Against: every adapter has to draw a grid out of a run of blocks. On iOS that means laying
     out text that lives in one `UITextView`'s linear storage as columns. TextKit 2 can place
     paragraphs side by side only with text-container tricks (exclusion paths, or one text
     container per column), which UIKit's single-container `UITextView` doesn't offer. In
     practice it is a text view per cell, with the selection, undo and keyboard handled across
     them. Arrow keys and selection across cells need rules in the engine. Of the three, this
     is the most work for adapters.
3. **A session rooted at a node.** The host opens a second `Session` view onto the cell's node
   (`open` with a root position or path). It shares the document and history with the main
   session, and its blocks, points and patches are relative to that node. The adapter shows it
   in a sheet or an inline text view.
   - For: full editing (marks, keys, rules, decorations) in an ordinary text view, without the
     main view learning grids. The same mechanism would serve footnote definitions, captions
     and other nested content.
   - Against: two sessions on one state need one owner of the transaction stream, revisions
     both views agree on, and mapping of each other's selections and decorations. The engine
     has nothing of this today.

Recommendation: option 1 for a first version, if plain-text cells are acceptable for a release.
Otherwise option 3, which also covers other nested content. Option 2 only if the web editor's
grid editing has to be matched on the phone.
