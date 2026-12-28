# An Android adapter: what it must do

Nothing here is built. This is what PlumeKit (`ios/Sources/PlumeKit`) does, written down for whoever writes
the Kotlin one: the rules, their order, the recordings that test each, and what Android has in place of UIKit.
`../README.md` ("Writing an adapter") is the short form, `../src/types.ts` the protocol, `../conformance/README.md`
how a recording is replayed, `ios/README.md` what iOS taught.

- **iOS** names the function to read. A bare name is in `Editor.swift`.
- **Recordings** are quoted by their `name`; the files are in `../conformance` and `../../plume-lydie/conformance`.
- **Android** claims come from the reference on developer.android.com, read in December 2026. **[unverified]**
  marks what is from experience or inference: try it on a device before building on it. Nothing marked or
  unmarked has been run.

Contents: [1 the shape](#1-the-shape) · [2 the engine](#2-the-engine-and-threads) · [3 opening](#3-opening-a-page) ·
[4 applying an update](#4-applying-an-update) · [5 edits](#5-edits-the-view-made-itself) ·
[6 selection](#6-selection) · [7 compositions](#7-compositions) · [8 autocorrection](#8-autocorrection) ·
[9 keys](#9-keys-return-and-backspace) · [10 blocks and cells selected](#10-whole-blocks-and-cells-selected) ·
[11 the cell editor](#11-tables-and-the-cell-editor) · [12 drawing](#12-drawing-over-the-text) ·
[13 images](#13-images) · [14 clipboard](#14-clipboard) · [15 the rest](#15-undo-find-remote-changes-requests) ·
[16 accessibility](#16-accessibility) · [17 where Android is harder](#17-where-android-is-harder) ·
[18 the harness](#18-the-harness-and-an-order-to-build-in)

## 1. The shape

One native text view holds the whole document. Each block's text is followed by `"\n"`, except the last's.
An object, inline or a block, is one U+FFFC; a line break in a block is U+2028. All offsets are UTF-16 units,
which are Kotlin's `Char`s too, so nothing is converted.

The adapter holds, beside the text: `blocks` as the engine last had them, each block's length and start, an
index from block key to position, the last `selection` and `format`, and these flags, each of which exists
because something broke without it:

| Held                    | Why                                                                                     |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `applying`              | Set while the adapter itself changes text or selection: the view's callbacks do nothing |
| `pending`               | Edits the view reported that are not sent yet, sent as one batch (5)                    |
| `composing`, `deferred` | A composition is on; the blocks whose look must wait for its end (7)                    |
| `carried`               | Where the view just deleted text, and its marks, which text typed there takes (5)       |
| `afterRule`             | The last update had `ruled`: the next Backspace is the engine's (9)                     |
| `caretHidden`           | Blocks or cells are selected. Do not read this back from a colour                       |

**One view or many.** iOS uses one because a selection must run across blocks. A `RecyclerView` of a field per
block gives that up, and with it the keyboard's own context. Start with one view.

**Which view.** Recommended: a subclass of `EditText`, whose `onCreateInputConnection` returns an
`InputConnectionWrapper` around the one `super` gives. It brings selection handles, the magnifier, the
selection menu, spell check and accessibility for text, as `UITextView` does **[unverified]** for a page with this many spans. The alternatives:

- A `View` of one's own with `BaseInputConnection` over an `Editable`: full control, and handles, menus and
  accessibility to write. The way out if `EditText` fights back (17).
- Compose: `BasicTextField` over a `TextFieldState` has `edit { }`, `selection` and `composition`, but no place
  to refuse an edit before it happens other than an `InputTransformation`, which sees a result and not the
  keyboard's call, and no objects inside text **[unverified]**. `PlatformTextInputModifierNode` with
  `establishTextInputSession` gives a node its own `InputConnection`: Compose's form of the `View` above. An
  `EditText` in an `AndroidView` is fine in a Compose app.

`EditText` lays text out with `DynamicLayout`. How it does on a page of 5,000 blocks is the first thing to
measure: iOS needs its layout to be lazy, and `DynamicLayout` lays the whole text out when it is set
**[unverified]**.

## 2. The engine and threads

**Two engines, one interface.** `Host` in `packages/plume-rs` and the JavaScript bundle have the same methods
with the same arguments, JSON both ways. On Android use the Rust one through JNI: `plume_call(method, bytes)`
takes the arguments as a JSON array, and gives bytes that `plume_free` takes back (`crates/plume-ffi/src/lib.rs`).
`JavaScriptSandbox` cannot be used: it evaluates in another process and answers with a `ListenableFuture`, and
an adapter needs its answer before the next key.

**Every call is synchronous, on the thread of the view.** iOS makes all of them on the main thread
(`Engine.dispatch`). The keyboard may read the text back right after a call, and must see what the engine made of
it. `InputConnection` methods come on the default handler's thread when `getHandler()` returns null, which for a
view is the main thread **[unverified]**. Only loading may happen elsewhere (`Engine.prepare`). The Rust host is
behind one lock, so a call from another thread, a save's, makes a keystroke wait. A `JNIEnv` belongs to its thread.

**The calls**, and who makes them (all in `Engine.swift`):

| Call                                                                                      | When                                                                                                             |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `open(config)`                                                                            | A page: `{ doc, mac, first?, placeholder?, editable? }`. Answers `{ id, rev, blocks, selection, format, more? }` |
| `more(id, count?)`                                                                        | The next blocks of a page opened with `first` (3)                                                                |
| `dispatch(id, intent)`                                                                    | Everything the person does. `rev` goes with every intent                                                         |
| `snapshot(id)`                                                                            | The view starts over (5)                                                                                         |
| `transact(id, steps, options?)`, `remote`                                                 | A change from elsewhere                                                                                          |
| `decorate(id, group, json)`, `find(id, json)`, `quote(id, range?)`                        | Decorations, find, a comment's passage                                                                           |
| `copy(id, range?)`                                                                        | `{ text, fragment, html? }` for the clipboard                                                                    |
| `changes(id)`, `document(id)`                                                             | Saving. `changes` starts anew from each call, so only the save may ask                                           |
| `openYjs`, `applyUpdates`, `applyAwareness`, `tick`, `setFocused`, `stateVector`, `state` | A shared page                                                                                                    |
| `close(id)`                                                                               | The page is left                                                                                                 |

- `mac: true` decides what `Mod` means. With `false` it is `Ctrl`, which is right for Android's hardware
  keyboards. The recordings are made with `true`: the harness opens with that.
- **`rev`**: send the one the view has, take the one in every answer. An intent with another is answered with
  `reset`, the whole document, and is not carried out.
- **The engine must never end the app.** iOS turns an answer it cannot read into an update that changes nothing,
  and reports the message (`Engine.parse`, `onError`). The Rust side answers `{ error, message }`, also for a
  panic. The next intent finds out whether the two are still in step.
- Undo groups by time (500 ms), so the engine needs a clock, and shared pages need secure randomness.

## 3. Opening a page

iOS: `load`, `show`, `openMore`, `finishOpening`, `focus`.

1. Before a page is open nothing is editable, nothing takes the keyboard and nothing reaches the engine. An input
   method may write into the view all the same: what it left is replaced.
2. `open` with `first: 60`. Set the text in one go, with `applying` set. Take `selection` and `format`; a page that
   begins with an object opens with it selected.
3. If the answer has `more`, ask for 120 blocks a turn of the main loop (a posted `Runnable`), until an update
   comes without `more`. Any other update brings all the rest, so never wait for this before sending a key.
   These updates count as no edit: they must not start a save.
4. Whatever needs the whole text (Select All, a comparison) asks for the rest first.
5. A `focus()` asked for before the page is there is kept for five seconds, and dropped if something else has
   the keyboard by then.
6. After any text the adapter set itself, call `InputMethodManager.restartInput(view)`: the documentation asks
   for it whenever text changes outside the input method's own flow. `invalidateInput` (API 33) is the lighter hint.

`EditorInfo.initialSelStart` and `initialSelEnd` must be right each time `onCreateInputConnection` runs, and
`setInitialSurroundingText` (API 30) spares the keyboard a round trip.

Recordings: every one has a `start`. "every block Lydie has, as it is drawn", "a placeholder on the empty line the
caret is in".

## 4. Applying an update

iOS: `apply`, `splice`, `restyle`. The order is what matters.

1. Take `find`, `ruled` (into `afterRule`), `requests`, `selection`, `format` and `rev` from the answer.
2. Set `applying`. Begin one batch edit on the text.
3. With `reset`: replace all text and all that is held. Else each patch in order, since a later one counts on the
   blocks of the one before:
   - `splice`: remove blocks after the key `after` (null: from the start), then insert. Mind the separator: a block
     removed at the end takes the `"\n"` before it, one inserted at the end brings one before it.
   - `block` with `whole`: put the block's text in again, objects too.
   - `block` with `text`: replace `from` to `to` in the block with `insert`, then restyle the block.
   - `block` without either: only the look changed.
4. Restyle the block before each one touched: the last block of a callout has room below it, and which is last
   just changed.
5. End the batch. If the cell editor's block changed, show it there, but not under marked text.
6. Composition: `composing` null while the view composes ends the native one; else mark the text again (7).
7. Selection, by the rules in 6. Then move the keyboard into or out of a cell (11).
8. Clear `applying`. Set the look of the next typed letter from `format.marks`. Redraw what lies over the text.
9. Tell the app: the toolbar's state always; "the document changed" only when there were patches or a `reset`,
   and the blocks were not just more of the page opening. Then act on `requests`.

**Never change spans under marked text in a composition.** Some iOS keyboards end it when attributes change. iOS
puts such patches in `deferred` and restyles at the end. Whether Android keyboards mind a span change is
**[unverified]**; do the same.

**Patches never tell the view what it already shows.** The engine works out what the view holds by the rule in 5,
and a plain keystroke is answered with no patch. An adapter that applies the rule wrongly looks right until the
next patch: compare the held blocks with the engine's after every step in tests (`mismatch`).

Android: change the `Editable` inside `beginBatchEdit`/`endBatchEdit`, with spans for marks. `TextWatcher` hears
these changes too, hence `applying`. An input filter on the `Editable` would change what the adapter put in: have none.

Recordings: all. "changes from elsewhere between keystrokes, in another block and in the caret's", "the page replaced
with its first or last block changed, gone or new", "Turn into: a line through every kind and back".

## 5. Edits the view made itself

iOS: `textView(_:shouldChangeTextIn:replacementText:)`, `textStorage(_:didProcessEditing:…)`, `flush`, `narrowed`,
`editNatively` in `Native.swift`.

**The view changes text inside one text block by itself; everything else it asks for.** Before a change:

| The change                                                          | What is sent                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Inside one text block, no line end (in a code block, line ends too) | Nothing yet: let it happen                                           |
| Across blocks, or with a line end                                   | `edit` with `applied: false`, and refuse the change                  |
| Return                                                              | `split`, also in code: the engine knows when Return leaves the block |
| Over a selected object                                              | Backspace: `delete` backward                                         |
| Blocks or cells selected                                            | See 10                                                               |

**After it happened**, for each change in the batch:

1. **Narrow it.** The view may report more than changed: iOS says `"x\n"` replaced `"\n"`. Compare with the held text
   from both ends, the end first, and send only the difference. If there is none, send nothing.
2. If it did not stay inside one text block after all, send it with `applied: true` anyway and start over from
   `snapshot`: the engine knows what to do, the view does not.
3. Update the held block by `editNatively`: inserted text takes the marks of the character before it; text typed
   where the view just deleted (`carried`, and the caret has not moved since) takes the deleted text's marks. A
   decoration does not grow at its edges.
4. Send `edit` with `from`, `to`, `text`, `applied: true`, `composing`, and on the last change of the batch
   `selection` when the caret is not at the end of the inserted text (6).
5. Set `carried` if text was deleted and none put in. Every other intent clears it.
6. If the answer changed text and more of the batch is waiting, their offsets are wrong now: start over.

**When a batch ends.** iOS collects changes and sends them at `textViewDidChange`, with a posted `flush` for changes
that come without it. On Android the documented equivalent is the outermost `endBatchEdit`: batches nest, and
an editor must not report to the input method inside one. A call outside a batch is a batch of one.

**On Android the keyboard tells you what it does.** `InputConnection` is the better source than `TextWatcher`, which
only says that `count` characters at `start` replaced `before` of them. Still narrow and compare: `commitText` often
carries a whole word of which one letter is new.

Recordings: "typing over a selection across blocks", "Backspace over the last bold letter, then typing", "Backspace
over a plain letter after bold, then typing", "Backspace and Delete with text selected, in one block and across two",
"code before the caret stops a rule, code after it does not".

## 6. Selection

iOS: `syncSelection`, `nativeSelection`, `movesSelection`, `same`. Most of the hard bugs were here.

1. **After an edit the view applied, its own selection is the truth.** The engine puts the caret at the end of what
   was inserted. Where the view's is elsewhere, the `edit` says so in `selection`.
2. **The engine's answer moves the caret only when the engine changed text**: `ruled`, `reset`, or a patch with
   `text`, `whole` or a `splice`. Otherwise leave the view's selection alone, whatever the answer says.
3. **Selection changes are sent as `select`**, but not while `applying`, not while edits are pending, not during a
   composition, and not when it is what the engine already has. The view has no direction, so compare both ways.
4. **Send any unsent selection before any other intent** (`syncSelection` at the start of `command`, `key`, `paste`,
   `split`): a tap and a key can come in one turn.
5. **The answer to a `select` is taken over the view's only** when it selects an object (a caret put on one), when an
   end was in a grid cell or on a fold's row (the engine widened it), or when the answer has a `splice` (a block
   above came or went). Any other answer is ignored, or a drag of the handles is fought.
6. **The range that stands for selected blocks is not a selection to send back.**
7. Answers to a command, a paste, a key or a remote change always set the selection.
8. Setting a selection is not free (8 to 10 ms on iOS). Do not set what is already so.

Android: `TextView.onSelectionChanged` is called inside the constructor and before listeners exist **[unverified]**.
Call `InputMethodManager.updateSelection(view, selStart, selEnd, candidatesStart, candidatesEnd)` whenever the caret
moves, but only after the batch is over; `TextView` does so by itself for its own changes **[unverified]**. A handle being dragged
sends many changes: rule 5 keeps them smooth.

Recordings: "an autocorrection in the middle of a word leaves the caret where the view put it", "a selection up to a
fold's row covers the callout, one before it does not", "a text selection from outside a grid table into a cell takes
the whole table", "changes from elsewhere inside and around selected text, then typing over it".

## 7. Compositions

iOS: `flush`, `wholeMarked`, `markAgain`, `endMarking`, `compositionEnded`.

**What is sent when:**

| Moment                             | Sent                                                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| The marked text appears or changes | `edit`, `applied: true`, `composing: true`, over **all** the marked text and not just what differs in it |
| It is committed with other text    | One more such `edit`, with `composing: false`                                                            |
| The composition is over            | The selection if it moved, then `compositionEnd`                                                         |
| It is given up                     | `edit` with empty text, then `compositionEnd`                                                            |

- Input rules do not run while composing. They run at `compositionEnd`, at the caret: so the selection must be right first.
- All of a composition is one step to undo.
- `update.composing` is where the engine has the marked text. **When it becomes null while the view is still composing,
  end the native composition and send no `compositionEnd`**: the engine ended it, and its rules must not run. This happens
  when something else is selected, and when the engine refuses the text (10).
- **Someone else's change must not end it.** Change only text beside the marked text, defer looks, and then mark
  the text again where `composing` says it is: other changes to the text make iOS forget what is marked. If
  `composing.block` is another block now, end the native composition silently and let the next go on there.
- When the marked text went over a selection the engine had to delete (cells, several blocks), the engine put the first
  text in: mark it from `update.composing`.
- With one shared cell editor, end a composition before moving to another cell.

**Android.** `setComposingText` replaces the composing region, or the selection when there is none, and marks the new
text; `commitText` behaves as `setComposingText` followed by `finishComposingText`; `finishComposingText` leaves text and caret as
they are; `setComposingRegion` marks text that is already there and changes nothing. So:

| Call                          | What the adapter does                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------- |
| `setComposingText(t)`         | `edit` from the region to `t`, `composing: true`                                                         |
| `setComposingRegion(a, b)`    | Remember the region. Send nothing: no text changed. An empty one is `finishComposingText`                |
| `commitText(t)` with a region | `edit` from the region to `t` with `composing: false` if it differs, then `compositionEnd` if one was on |
| `commitText(t)` without       | An ordinary `edit`                                                                                       |
| `finishComposingText()`       | `compositionEnd` if the engine was told of a composition, else nothing                                   |

- The start and end of a region may come in either order, and are clipped to the text.
- `newCursorPosition` counts from the end of the text when above 0 (1 is right after it), else from its start. Anything
  but 1 is the `selection` of the `edit`.
- The caret and the composing region are independent of each other. The engine ends a composition when the
  selection leaves the marked text, so a caret put elsewhere with the region kept has to be tried **[unverified]**.
- The region is spans in the `Editable`: `BaseInputConnection.getComposingSpanStart`, `getComposingSpanEnd` and
  `removeComposingSpans`. Marking again after a remote change is `setComposingRegion` on one's own connection
  **[unverified]**, then `updateSelection` with the new candidate positions.
- To end one from this side: `finishComposingText()` on one's own connection and `restartInput`, or the keyboard goes on
  with a word it thinks it holds.

Recordings: "Japanese: kana, converted twice, committed inside a sentence", "Japanese: a clause of three parts, its
first part converted again, in a list item", "Korean: syllables built from their letters, one after the other, in a
heading", "Chinese: pinyin over a selected word, a candidate picked, and one given up", "dead keys: accents in plain
and bold text and at its edge", "an input rule waits for a composition to end", "a composition whose text a rule
takes, and one in code that none does", "a slow composition is one step to undo", "a composition ends where it is when
blocks are selected or the caret goes elsewhere", "changes from elsewhere during a composition: another block, before
it, after it", "text beside a composition removed by someone else", "the block a composition is in moved into a quote
by someone else", "a composition in a callout while someone else writes in it and folds another", "input methods in a
cell, and in the line of a toggle after it".

## 8. Autocorrection

iOS: `flush`, `nativeSelection`. No special path: the keyboard replaces a word, the change is narrowed ("im" to "I'm" is "i" to
"I'"), and the `edit` says where the caret is, since it is not at the end of what was put in. An adapter that sends
the whole word passes the recordings too.

What iOS's keyboard sends, for comparison: the word replaced, then the space, in one turn; a second hyphen deletes the
first and inserts a dash; a second space replaces the first with a full stop and inserts another.

Turned off on iOS because the engine and the web do not do them: inline predictions, which are written into the text before
anyone takes them, and smart delete, which removes a space beside a deleted word.

Android: a correction arrives as any of these, and all must work: `setComposingRegion` over the word and then `commitText`
**[unverified]**; `deleteSurroundingText` and then `commitText` **[unverified]**; `replaceText` (API 34), documented as
`finishComposingText`, `setSelection` and `commitText` in one. `commitCorrection` only tells of a correction. A tap on
a red underline replaces the word through `TextView` and no `InputConnection` call **[unverified]**, so keep a `TextWatcher`
as a net for changes nothing announced.

Keep suggestions on: `TYPE_CLASS_TEXT` with `TYPE_TEXT_FLAG_MULTI_LINE`, `TYPE_TEXT_FLAG_CAP_SENTENCES` and
`TYPE_TEXT_FLAG_AUTO_CORRECT`.

Recordings: "autocorrections: a word before the caret, in an item, a heading and a quote", "autocorrections keep the
marks of the word they replace", "autocorrections in a cell, before and after the caret", "a word corrected after the
caret leaves the caret before it", "a word corrected after the caret, in an item, with the caret staying in its word",
"punctuation a keyboard rewrites: an ellipsis, a full stop for two spaces, quotes".

## 9. Keys, Return and Backspace

iOS: `hardwareKey`, `wantsKey`, `arrowRule`, `cellKey`; `TextView.swift` names keys and catches Backspace at the start.

**The list of keys that go to the engine** is in `../README.md` ("Keys an adapter sends"). PlumeKit's differs in one thing:
Delete at a block's end goes as the key `Delete`. When the engine answers `handled: false`, the platform does what it would have.
No key goes while composing.

**Backspace** is the engine's (`delete`, backward, `character`) and not the view's:

- right after a rule (`afterRule`): it takes the rule back;
- at the start of a block: it lifts an item, turns a heading into text, joins lines;
- with blocks, cells or an object selected;
- at the very start of the text, where iOS asks nobody and Android's `deleteSurroundingText(1, 0)` has nothing to
  delete. **An empty first line is where this is noticed.**

Everywhere else the view deletes and reports it.

**Android has two ways to say Backspace**, and one keyboard may use both: `deleteSurroundingText(1, 0)`, and a
`KEYCODE_DEL` event through `sendKeyEvent` or `dispatchKeyEvent`. The documentation discourages key events for editing text;
some keyboards send them when there is nothing before the caret, or always **[unverified]**. Send both to one function.
More than one character, or `deleteSurroundingTextInCodePoints`, is an `edit` with empty text when it stays in the
block; over a block's start, delete to the start and give the engine one `delete`. Never half a surrogate pair.

**Return** is `commitText("\n")`, a `KEYCODE_ENTER`, or `performEditorAction`, by keyboard and `imeOptions` **[unverified]**. With a word
still composing it can come as one `commitText("word\n")` **[unverified]**: split it into the word, `compositionEnd` and `split`.

**Hardware keys**: `onKeyDown` with `event.isCtrlPressed`, `isShiftPressed`, `isAltPressed`, named as the engine's keymap has
them ("Ctrl-Shift-7", "ArrowDown"). Name digits and letters by `keyCode` and not by the character: Shift and Alt change that.
Undo, redo, cut, copy and paste have to be taken before `TextView` does them. Back is no Escape.

Recordings: "Backspace right after an input rule takes it back, and only then", "Backspace takes back a heading's rule
and leaves what was typed", "Backspace in an empty item and at the start of the first item", "Shift-Return, Delete at
a block's end, select all and type", "Tab nests an item, Shift-Tab lifts it, also in tasks", "a closed toggle: the
arrows go past its hidden blocks, and typing lands there", "ArrowDown out of a code block that ends a callout stops in
a new line", "out of a code block: three Returns, ArrowUp at the page's start, Backspace when empty".

## 10. Whole blocks and cells selected

iOS: `shouldChangeTextIn`, `onCompose`, `cellShouldChange`, `caretHidden`, `Grid.tint`.

With `selection.blocks` or `selection.cells` there is no caret and no text highlight: the view tints the blocks or cells. Every
key goes to the engine, and typed text as an `edit` with `applied: false`.

- **Blocks**: a letter does nothing, on purpose. The engine answers `handled: false` with `composing` null. An input method writes
  without asking, so it is stopped before its text is in: iOS refuses `setMarkedText`. On Android do not pass the call on, answer
  `true`, and `restartInput`, or the keyboard keeps a word that is nowhere.
- **Cells**: a letter replaces the text of all of them and lands in the head cell. Backspace clears them, or removes the table when
  all are selected. Return and Shift-Return only put the caret at the end of the last one's text.
- Hide the caret with `setCursorVisible(false)`; the selection highlight has to go too, and the handles **[unverified]**: a range as long
  as the blocks brings them up. Holding a bare caret in the view, and the blocks only in the adapter, may be simpler here.

Recordings: "typing after Escape selected the block", "blocks selected by their handles, and typing over them", "one
block selected by its handle or by Escape: letters do nothing, Delete removes it", "an input method over selected
blocks", "an input method over selected cells", "Return after Escape: the caret at the block's end, in a list, code
and a quote too", "cells selected and Return: their text stays, the caret at the end of the last of them", "every cell
selected and a letter typed: it takes the place of their text, and undo gives it back", "every cell selected and
Backspace: the table goes, and undo gives it back", "every cell selected and an input method: what it commits takes
the place of their text", "Shift-Arrow at a cell's edge selects cells, and typing clears them".

## 11. Tables and the cell editor

iOS: `Grid.swift`; `bindCell`, `enterCell`, `cellDidChange`, `cellSelectionChanged`, `followSelection`, `focus`, `reveal`.

A text view lays text out in one column, so a grid is not in it. What iOS does, and Android can do the same:

1. A cell's blocks keep their place in the main text, so offsets stay right, but as placeholders: one U+FFFC for each UTF-16 unit,
   tiny and clear. **Not the cell's text**: the keyboard reads around the caret and would learn and predict from words nobody sees.
2. The first cell's block reserves the grid's height above itself. Over that room lies a view of its own, sideways scrollable,
   its cells drawn as plain text.
3. **One** second text view edits whichever cell has the caret, moved from cell to cell, so the keyboard never closes.
4. What is typed there is copied into the placeholders and sent as an `edit` with `applied: true`, like any other. A patch is applied to both.
5. After every update the keyboard follows the selection's head: into that cell's editor, or back to the main text.
6. The main view does not scroll a cell's caret into view: do it on typing, on entering a cell and when the keyboard comes.

Which column a cell is in has to be worked out: `cell.column` counts the cells before it in its row, and one that spans rows from above
pushes it on (`GridView.update`). Columns without a width share what is left.

Android: the reserved room is a `LineHeightSpan` on that paragraph **[unverified]**, the overlay a child of a `ViewGroup` around the `EditText`,
scrolled with it. Moving focus from one `EditText` to another in the same window should keep the keyboard up **[unverified]**; moving one
cell editor among parents detaches it, which may end its input connection **[unverified]**. Keep it a direct child of the
overlay and change its position instead.

With `tables: "object"` a table is one object and a cell is edited in a sheet (`CellEditor`, the event `editCell`). It is the way to ship before
grids work. `handled: false` there means the cell holds an image or a list: say so, and keep the sheet open.

Recordings: "Tab through the cells, a new row after the last, Shift-Tab back", "Return in a cell, and Backspace at a
cell's start", "several lines pasted into a cell stay in it, and Tab goes on to the next", "every cell selected and
something pasted: lines stay lines, cells fill the table", "changes from elsewhere in the table a composition is in,
and with cells selected", "a cell of two paragraphs: Return splits, Backspace joins, the arrows leave from its edges",
"a table as one object, a cell edited through editCell".

## 12. Drawing over the text

iOS: `Style.swift`, `Decorations.swift`, `Objects.swift`. The engine says what there is; the look is the adapter's.

| From the engine                               | On iOS                                                  | On Android                                                              |
| --------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------- |
| `runs` (marks)                                | Attributes                                              | `StyleSpan`, `TypefaceSpan`, `StrikethroughSpan`, `BackgroundColorSpan` |
| Indents of `containers`                       | Paragraph styles                                        | `LeadingMarginSpan`                                                     |
| `style.marker`, for containers from `lead` on | A view beside the first line                            | Drawn in the margin by `LeadingMarginSpan`; a checkbox also needs a tap |
| `style.bar`, `style.fill`, `style.title`      | Views behind the text                                   | Drawn in `onDraw` before `super`, from the `Layout`'s line positions    |
| `atoms`, blocks of kind `atom`                | An attachment that keeps the space, a view laid over it | `ReplacementSpan`: `getSize` keeps the space, `draw` draws              |
| `decorations` with a range                    | Background or text colour                               | Spans                                                                   |
| A decoration with `from == to`, a placeholder | A caret with a name; grey text over the line            | Drawn over the text                                                     |
| `style.fold`                                  | A button: the whole title, or the end of the first line | The same                                                                |

- A view node the adapter does not know draws its `fallback`.
- Go by `style.fold` and not by the attributes: a find, a reader or the caret may have it open in the view alone.
- A tap on a marker is the event `toggle` with the **container's** key, on a fold's row `unfold` with the block's. A reader's folds
  work too. A tap on an object selects its one character. A tap on a link opens it only if nothing was selected when the finger came down.
- Only what is near the screen is drawn, and only again when something moved.
- `ReplacementSpan.draw` is not called when the span covers the whole text and no height was set in `getSize`: set it. A `ReplacementSpan`
  draws on one line and takes no touches, so a picture that reacts needs a view over it, as on iOS.
- Everything scales with the text size: `sp`, and restyle all when `Configuration.fontScale` changes, but not during a composition.

Recordings: "every block Lydie has, as it is drawn", "code coloured by its tokens, which typing in it moves",
"decorations: find matches follow typing, a collaborator's caret stays put", "a closed callout shows a fold row,
tapping it unfolds, the marker folds again", "a callout made closed is open in the view while the caret is in it", "a
task's checkbox tapped ticks it, tapped again clears it".

## 13. Images

iOS: `ImageLoader`, `ImageStore`, `PlumeAttachment` in `Objects.swift`; `PastedImages.swift`.

- `src` is as the page has it. The app is asked where it is: a file, an address, none, or not now. The answer may come late, or never.
- An address that does not load is asked for once more with `fresh` (a signed one runs out). A failure is not remembered.
- The cache is by page and `src`: the same file name on another page is another file. It is emptied at sign-out.
- Until it is there, and when it cannot be, the alt text shows. When it arrives, its height changes and the line is laid out again, which
  is no edit.
- **A pasted image is the app's to store.** Take it only when it is what was copied: beside HTML that has text, an image is a picture of that text.
- Android: a keyboard can send images (`commitContent`, with `EditorInfo.contentMimeTypes`), and API 31 gathers paste, drop and keyboard in
  `onReceiveContent`. What comes is a `content:` address with a permission that ends: copy the bytes at once.

Recordings: "an embed of an image file is an image, one of a page is not", "an image block: selected and removed,
brought back, Backspace after it". Loading is in no recording: iOS tests it in `Proof/SelfTest.swift`.

## 14. Clipboard

iOS: `copy(cut:to:)`, `pasteFromPasteboard`.

**Copy** asks the engine and puts three things there: plain text, HTML, and the engine's `fragment`. Cut is a copy and a `delete`.
**Paste** takes the first of: the fragment, only while the clipboard still holds this view's own copy; images (13); HTML, with the plain text
beside it; plain text. The engine makes of each what the web does: Markdown's marks, addresses, cells, lines.

Android: `ClipData.newHtmlText(label, text, html)` and `ClipData.Item.getHtmlText()`. A second type for the fragment needs an extra in the
`ClipDescription` or a `content:` address **[unverified]**; keeping the fragment in the app beside the clip it belongs to is simpler. Override
`onTextContextMenuItem` for `android.R.id.copy`, `cut`, `paste` and `pasteAsPlainText`: `TextView`'s own would put styled text into the
`Editable`. Reading the clipboard shows the person a notice on recent versions **[unverified]**: read it only on paste.

Recordings: "HTML pasted: a Google Docs line into a paragraph, a list after it", "pasting several lines of plain text
into a paragraph, a list item and code", "Markdown's marks pasted as text become marks, and undo takes all of it
back", "what is pasted into code or copied in the editor keeps its characters", "cells pasted into a table with short
rows, which get their missing cells".

## 15. Undo, find, remote changes, requests

- **Undo is the engine's alone** (`EngineUndoManager`). `TextView` has an undo of its own, reached by Ctrl-Z and the selection menu
  **[unverified]**: take `android.R.id.undo` and `redo` in `onTextContextMenuItem`, and the keys, and send the commands `undo` and `redo`.
  Availability is `format.canUndo`.
- **Remote changes** (`transact`, `applyUpdates`): send what is pending first, or the engine answers to a text the view no longer has. Then apply
  as any update, selection included.
- **A shared page** also answers with `yjs` and `awareness` to send on, and with `editable`, `reason`, `code` and `gap`: it may turn read-only with any
  answer, and editable again with any later one. Tell it when editing begins and ends (`setFocused`).
- **Find**: matches come as decorations; scroll to `find.at`. A match in a closed fold opens it in the view alone.
- **Requests** (`openLink`, or `host` with a `name`) are for the app. One with an `id` waits for the command `respond`.
- **Typing ahead** (`[[`, `/`) is read by the adapter from the text before the caret, not by the engine (`findTypeahead`, `complete`).
- **Leaving**: send what is pending, then ask for `changes`. An event sent by a view on its way out may be lost, so the app asks. A process
  can be ended any time after `onStop`: save there.

Recordings: "undo by pauses: what is typed within half a second is one step", "undo takes back what the host put in
too, unless the host says not to", "find: matches while typing the query, the next and the last, one typed anew",
"Mod-Alt-9 asks the host for a page, and its answer turns the line into the link".

## 16. Accessibility

iOS gets the text from `UITextView`, and adds actions on what the caret is in (`accessibilityActions`): tick or untick a task, open a link. Objects
and cells are elements with labels; a table's cells are read from the grid, never from the placeholders.

Android: `EditText` describes its own text, with movement by character, word and line. What lies over it is not in it. Give a virtual tree through
`View.getAccessibilityNodeProvider()`; `ExploreByTouchHelper` does most of that work. Needed as nodes: checkboxes (`setCheckable`, `setChecked`), fold
markers (expand and collapse actions), objects with their `label`, and tables with `CollectionInfo` and `CollectionItemInfo`. A `ReplacementSpan` can
have a content description from API 30. Whether TalkBack reads a virtual tree well on a view that is itself an editable text is **[unverified]**, and so
is what it says of the placeholders: overlay children that are real views may be the safer start. Headings inside one text node cannot be stepped through
as headings **[unverified]**.

No recording tests this. The list to go through by hand is in `ios/HAND-TEST.md`.

## 17. Where Android is harder

1. **Every keyboard is different.** iOS has one, whose calls could be written down (`ios/README.md`, "What the keyboard sends"). Android's come from
   Google, Samsung, Microsoft and others, and the interface leaves them free: "the IME may use them however they see fit", says the reference of selection and
   composing region. Record the calls of each one on a device, and make those recordings tests.
2. **Plain English is a composition.** Many keyboards mark the word being typed and commit it at the space **[unverified]**. On iOS only Japanese and its like do.
   So everything in 7 runs on every word: rules wait for the word to end, looks are deferred, and any slip in ending a composition is seen at once. **Get 7 right before anything else.**
3. **A tap into an old word makes it the composing region** (`setComposingRegion`) **[unverified]**, and the next letter replaces the whole word. Narrowing (5) keeps the marks of
   the letters that stay, but an `edit` of a composition covers all marked text: a word that is half bold is where to look.
4. **`commitText` or `setComposingText` for the same letter** is up to the keyboard, its settings and the field. Handle both everywhere; test with suggestions on and off.
5. **The keyboard keeps its own copy of the text.** If the engine changes something and the keyboard is not told, its next call uses old offsets and letters double or vanish.
   After an update with patches: `updateSelection` if the text around the caret is what the keyboard expects, else `restartInput`. The latter ends the word being typed, so not on every key.
   A rule that fires (`# `) needs it.
6. **Calls come from another process and can be late.** The reference warns editors of races in `deleteSurroundingText`. Return `false` once the connection is no longer valid.
7. **Selection handles** belong to `TextView`: they come up for any range, and cannot be drawn over a grid. One selection cannot run from the page into the cell editor. iOS has the same limit, and takes the whole table.
8. **The floating menu** needs `ActionMode.Callback2.onGetContentRect` when what is selected is not text (blocks, cells).
9. **Stylus handwriting** (API 33, on for views with an input connection) brings gestures as `performHandwritingGesture` (API 34). Say which are supported, or turn it off with `setAutoHandwritingEnabled(false)` until it is tried.
10. **Landscape** may put the keyboard's own full-screen editor over the page: `IME_FLAG_NO_EXTRACT_UI`, and `IME_FLAG_NO_FULLSCREEN` **[unverified]**.
11. **The view is made anew** on rotation and theme changes unless the activity handles them. The session must outlive the view: hold it above, and start the new view from `snapshot`.
12. **Emulators have one keyboard.** What passes there says little of 1 to 4.

## 18. The harness, and an order to build in

`ios/Sources/Proof/Conformance.swift` is the model: 500 lines that replay every recording through the view and compare blocks, shown text, selection (also the native one), format, `handled`,
requests, find and composition after each step, then the whole view against the engine (`mismatch`). In Kotlin:

- Type through the view's own `InputConnection` (`commitText`, `setComposingText`, `deleteSurroundingText`), not by changing the `Editable`. Run all recordings twice: letters as `commitText`, and
  each word as a composition committed at its end. The second is what most phones do, and may split undo steps where the first does not.
- `replace` steps: once as `setComposingRegion` and `commitText`, once as `deleteSurroundingText` and `commitText`.
- Keys through `dispatchKeyEvent`, pastes through the clipboard, taps through the views' click handlers.
- A list of recordings that are expected to differ, each with its reason, which fails when one passes. iOS's is empty.
- It needs a device or an emulator. `EditText` under Robolectric has no real layout **[unverified]**.

Build in this order, each step with the recordings it makes pass:

1. The engine over JNI, and the protocol read and written. No view: replay the intents alone, as `packages/plume-rs/crates/plume-engine/tests/recordings.rs` does.
2. An `EditText` with text blocks: opening, updates, edits, selection (3 to 6). Measure 5,000 blocks now, before anything depends on the choice in 1.
3. Compositions and autocorrection (7, 8), then **a day with three real keyboards**. If `EditText` is in the way, this is when to change to a view of one's own.
4. Keys, Return, Backspace, selected blocks (9, 10).
5. Marks, lists, callouts, folds, objects, images, clipboard (12 to 14), with `tables: "object"`.
6. Grids (11), accessibility (16), shared pages (15).

What the recordings cannot tell, and iOS tests otherwise: scrolling, speed (a key under one frame on a long page), loading images, focus, rotation, the look, and everything in 17.
