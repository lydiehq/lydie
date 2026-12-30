# PlumeKit and its proof

`Sources/PlumeKit` is Plume's iOS adapter: one `UITextView` on TextKit 2 holding the whole
document, blocks separated by `"\n"`, and the engine bundle in a JavaScriptCore context on the
main thread. Lydie's iOS app (`apps/ios`) uses it as a Swift package.
`Sources/Proof` is a small app around it, built without an Xcode project.

```sh
SIMULATOR=<udid> ./build.sh                  # the standard schema's sample document
SIMULATOR=<udid> ./build.sh -lydie [-end]    # a page of Lydie's nodes (-end: scrolled to its end)
SIMULATOR=<udid> ./build.sh -lydie -grid [cells|wide]   # a grid cell being edited
SIMULATOR=<udid> ./build.sh -selftest        # both schemas; prints the result as JSON
SIMCTL_CHILD_JSC_useJIT=false SIMULATOR=<udid> ./build.sh -selftest -long   # timings, 5,000+ blocks
PLUME_TABLES=object SIMULATOR=<udid> ./build.sh -selftest   # tables as one object, edited in a sheet
SIMULATOR=<udid> ./build.sh -selftest -conformance [-only <part of a name>]   # replay the recordings
```

`-conformance` replays every recording in `packages/plume/conformance` (README there) and
`packages/plume-lydie/conformance` on the
engine bundle its schema and options ask for (`plume.js`, `lydie-object.js`, `lydie-grid.js`,
`hosted-object.js` or `hosted-grid.js`, the last two from `packages/plume-lydie/native/hosted.ts`): typing through the text view,
autocorrection through `UITextInput.replace(_:withText:)`, keys through `hardwareKey` (`Mod` as `Meta`), Return, Backspace and forward
delete as the keyboard makes them, pastes through a pasteboard, taps through the tap handlers,
remote steps through `transact`. After each step it compares the blocks as the adapter holds
them, the text each block shows, the selection (and the text view's range), the toolbar's state,
`handled`, the requests and `mismatch()`, and reports the first difference with what was sent.
A recording the adapter cannot honour yet goes in `Conformance.expectedToDiffer` with the reason;
one listed there that passes fails the run. `HAND-TEST.md` is what only a person can check.

`SIMULATOR=<udid> ./uitest.sh [-only <test method>]`, after `build.sh`, types on the simulator's real
software keyboard, headlessly: `UITests/KeyboardTests.swift` is an XCUITest bundle built with
`swiftc` into a copy of Xcode's `XCTRunner.app` and run from a hand-written `.xctestrun`, so there is
no Xcode project. Each test taps the same keys into a plain `UITextView`, the page and a table's cell
(`-keyboard plain|page|cell`; `head` is the page with a head over it, for a drag that starts there) and wants the same text and caret; it prints every edit UIKit made on
the plain one. The others tap, drag and rotate: handles, the edit menu, shortcuts, tables, Japanese, a
swiped word. About fifteen minutes. The run gives the simulator an English and a Japanese (romaji)
keyboard, unless it has a list of its own, and takes them away after. A test that switches keyboards
switches back: the last one used is what the next test gets.

The Lydie engine is the apps' own bundle entry (`packages/host/src/engine/plume.ts`),
built with `--define PLUME_TABLES=...`: `grid` (the default) or `object`. The long page is on that
engine too, with a grid table every 200 blocks. `shared.js` is the app's engine for hosted pages, on
which the self-test has two replicas edit one page.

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
- `Grid.swift`: tables drawn as grids, cells as static text and one cell editor (below).
- `TextView.swift`: the `UITextView` subclass: undo, hardware keys, the edit menu, and `HeadPan`.
- `Engine.swift`: the script in JavaScriptCore, evaluated when first needed, and its calls, those of a
  shared page (`openShared`) too.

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
- **Programmatic `insertText` and `deleteBackward` ask no delegate.** The keyboard's do. A helper
  that types for a test calls the delegate first (`press`, `pressInCell`, `backspaceInCell`).
- **With Increase Contrast, `tintColor` never reads back as `.clear`.** UIKit answers an adjusted
  colour, so whether the caret is hidden (selected blocks, selected cells) is a flag
  (`caretHidden`), not a comparison with the colour.
- **Overlays exist only near the screen.** A test that checks one scrolls its block into view
  first, a few rounds (TextKit's estimates move as it lays out), and assumes no text size.
- **After an edit the view made, its selection is the truth.** Autocorrection replaces "im" with
  "I'm" and leaves the caret after the word; narrowed, that is "I'" for "i", and the engine puts the
  caret after what was inserted, before the "m". The edit carries the text view's selection when it
  is not the end of the insert (`nativeSelection`), and the engine's answer moves the caret only when
  the engine changed text too (`movesSelection`). UIKit has set the selection by `textViewDidChange`,
  not yet when the storage reports the edit. In a batch only the last change can carry it.
- **What the keyboard sends** (iOS 27, seen by `UITests`): autocorrection is one storage edit over
  the word, then `insertText(" ")` in the same turn, each with its own `textViewDidChange`. A quote is
  inserted curly at once. The second hyphen deletes the first, then inserts "—". The second space
  replaces the first with ".", then inserts " ".
- **Inline predictions are off.** The grey rest of a word is written into the text storage before
  anyone takes it, so the engine had it and a save would have written it. The bar above the keyboard
  still offers words. A web view has them off unless its app asks for them.
- **Smart delete is off.** UIKit removes a space beside a deleted selection; the engine and the
  web do not, so `smartInsertDeleteType` is `.no` on both text views.
- **Setting the selection is expensive.** Programmatic `selectedRange` costs 8–10 ms in the
  simulator whatever the document's size: UIKit syncs the keyboard's state, tokenizer included.
  Don't set it when it is already right.
- **The undo manager is the engine's.** The text view's `undoManager` is replaced by one that
  registers nothing and sends the engine's undo and redo. Shake, Cmd-Z and the three-finger
  gestures all go through it.

- **Keys.** UIKit gives no way to construct a hardware key press. `pressesBegan` names the key
  (`TextView.name`), and `PlumeEditor.hardwareKey` decides, by "Keys an adapter sends" in
  `packages/plume/README.md` ("Writing an adapter"), whether it goes to the engine; the self-test calls `hardwareKey`.
  Selected blocks (`selection.blocks`) get a tint view and a clear tint colour, so UIKit draws
  neither caret nor highlight. The text view still holds their range, which `syncSelection` does
  not read back as a new selection.
- **Tables** are grids (below). With `tables: "object"` they are one object, and a cell is edited
  in a sheet (`CellEditor`): a tap finds the row and column, and Done sends `editCell` with plain
  text.
- **The pasteboard.** Copy and cut put plain text, HTML (`public.html`, from the engine's `copy`)
  and the engine's fragment (`co.lydie.plume.fragment`) on it. Paste takes this view's fragment
  while the pasteboard still holds that copy (its change count), then HTML, then plain text.
  Images on the pasteboard (`public.png`, ...) are not pasted.
- **In an app, ask for results rather than events while a view leaves.** Events from a native view
  that is being removed may reach nobody, so `flush` returns the changes instead.

- **The engine never ends the app.** A call that throws answers an update that changes nothing,
  and the message goes to `PlumeEditor.onError`. The next intent finds out whether the engine is
  still in step (if not, it sends the whole document).
- **Typing ahead is read from the text before the caret.** An unfinished `[[query` or `/query`
  (at a block's start or after a space) goes to `onTypeahead`. The host shows a list, and
  `complete(_:command:args:)` replaces the typed range: it selects the range, then
  `insertWikiLink` replaces it, or the range is deleted and a block command runs.
- **Images** come from the host: `resolveImage(src, fresh, done)`. One that did not load is asked for
  once more with `fresh`, failures are not remembered, and the cache is keyed by `imageScope` (the
  page) and source.
- **A head over the text** belongs to the host, in `setInsets`. A change of the inset moves the offset
  with it while the text is edited or the head is off screen, so the text stays still; at the top of
  the page the text moves with the head. A drag on the head goes through `HeadPan`, which moves the
  offset itself: iOS 27 lets the text view's own pan begin on a view around both, and nothing scrolls.
- **A shared page** (`openShared`) is a replica of a Yjs document the host holds. `onShared` tells of
  what the person did, at once; `editable`, `reason` and `gap` come with every answer.
- **Before a page is open** (`Engine.isOpen`, `blocks` empty) the text view is not editable and cannot
  become first responder, and nothing reaches the engine. An input method can still change the text
  storage: `locate` and `point` answer nil then, and opening the page replaces what it left.
- **A cell with an image or a list is not edited as text** in object mode: the engine answers
  `handled: false` to `editCell`, and the sheet says so and stays.
- **`placeholder`** is set before a page opens: the engine is told it then. It is drawn over the first
  line of an empty page (one empty paragraph), which has no layout fragment to place it by, and, from
  the engine's `placeholder` decoration, on the empty line being typed in.
- **`focus()`** before a page is open is kept for five seconds: the page takes the keyboard as it opens,
  unless something else has it by then. `blur()` takes it back.
- **Long pages open in steps** with `opensInSteps`: 60 blocks at once, then 120 a turn of the run loop
  (`Engine.more`). A key on the way brings all the rest in its answer; `finishOpening()` does so for
  whatever reads the whole text (Select All, `mismatch`). It counts as no edit.
- **Folds.** A container whose style has `fold` gets a marker: its whole title is the button, or the
  first line's end when it has no title. The tap is the event `toggle`, sent for a reader too.
  Folding what the caret is in moves the caret to the fold's row, so that answer's selection is set.
- **Find** (`find(_:)`, `findStatus`): matches are decorations of the group `find`, the current one in a
  colour of its own; the view scrolls to it.
- **TextKit leaves out the space before the first paragraph.** Tables and callouts are drawn in that
  space, so when one starts the page it is added to the top inset (`makeRoomForFirst`). Hosts read
  `topInset`, not the text container's.
- **One text view edits every cell**, so a composition is ended before it moves to another
  (`enterCell`); UIKit would carry the marked text along.

## Working with the simulator headlessly

- **`simctl` processes can outlive you.** `xcrun simctl launch --wait-for-debugger` left without a
  debugger, or a `terminate` aimed at it, stays alive and blocks every later `install` on that
  device: `build.sh` hangs at install. Look for them with `ps -A | grep simctl` and kill them, then
  the app process (`pkill -9 -f PlumeProof.app/PlumeProof`).
- **Attaching lldb is not headless.** It may wait on a debugger authorisation dialog.
- **To see why the app dies at launch,** read its console instead:
  `xcrun simctl launch --console-pty --terminate-running-process <udid> co.lydie.plume.proof > out.txt &`,
  then kill it after a few seconds. `log show` on the simulator is slow, and macOS has no `timeout`.

## Try by hand

About half an hour with a real phone. These are the recordings whose input is a guess (`assumed` in their file), and what
nothing here can do. The most likely to be wrong come first. Add the keyboards first: Settings, General, Keyboard, Keyboards: Japanese
(Romaji and Kana), Chinese Simplified (Pinyin), Korean. For 1 to 5 open one page of a hosted workspace on the phone and in a browser on a
computer. Write down what you typed, what you saw, the iOS version, and whether Notes does the same.

1. [ ] **Japanese while someone else types in the same line.** Phone: put the caret in the middle of a line, type `kanji` and do not pick
       anything: かんじ is underlined. Computer: type a word at the start of that line, then one right after the underlined text. Phone: pick 漢字.
       → 漢字 once, both words there. Wrong: かんじ漢字, the underline gone early, or a word missing.
2. [ ] **Two people begin in the same new line.** Make an empty line. Tap into it on the phone and click into it on the computer, then both type a
       sentence at the same time, with an emoji and once in Japanese. → Both sentences whole, one after the other. Wrong: letters of one in the
       other, a word twice.
3. [ ] **The line goes while you compose.** As 1, but the computer deletes the whole line, then try again with a table's row. → The kana go,
       what you pick next lands at the caret, once. The keyboard still works after.
4. [ ] **Autocorrection while someone else types.** Phone: type `teh` and wait. Computer: type a word at the start of the line. Phone: press
       space. → "the" in the right place, no letter lost on either side. Do it a few times fast.
5. [ ] **The page cannot be edited for a moment.** Turn on flight mode on the phone while something is underlined, pick a word, turn it off.
       → The word is there on both.
6. [ ] **Korean.** Type 한 and then ㅏ: 하나. → The ㄴ moves to the next syllable, nothing doubles. Then in bold, in a list and in a table's cell.
7. [ ] **Taking a correction back.** Type `teh` and a space, then Backspace, and tap `teh` in the bubble. → `teh`, once, the caret behind it.
       Go on typing.
8. [ ] **Dictation.** Say "meet at five, bring tea" in a paragraph, then in a cell, and watch the words change as you speak. → No word twice.
       Undo once. How much goes?
9. [ ] **Pinyin in parts.** Type `nihaoshijie`, pick only 你好, then 世界. → 你好世界. Then a tap in another line before picking the second.
10. [ ] **Text replacement.** Settings, General, Keyboard, Text Replacement: `omw` → On my way!, and `@@` → your address. Type each and a space.
        → The words; the address becomes a link.
11. [ ] **Keys while text is underlined**, with a hardware keyboard: Return, Tab, Escape, Command-B and Command-Z, each while かん is
        underlined. → Return and Escape are the input method's. Say what the others do, and what they do in Notes.
12. [ ] **A tap away.** While かん is underlined tap another line, a link, another cell, and select a word. → かん stays as text, the
        caret where you tapped.
13. [ ] **Emoji.** Insert 👩‍👩‍👧‍👦, 👋🏽, 🇩🇰 and 1️⃣ from the picker, in bold text and over a selected word, then Backspace each. → One press takes one.
14. [ ] **Correction at the end of a line**: `teh` and Return. → "the", and a new line.
15. [ ] **Accents** on a hardware keyboard: Option-E, then E, then Option-E and X. → é, then ´x.

What iOS is known to send for autocorrection, two spaces, quotes and dashes is under "What an adapter author must know": the keyboard
tests saw it. Swipe typing and voice are in `HAND-TEST.md`.

## Grids

`UITextView` lays its text out in one column, so a grid cannot be part of it. A table's cell blocks
keep their place in the main text storage, where the engine's offsets need them, drawn hidden
(`Shape.hidden`: a 0.5 pt clear font and line height), and holding placeholders (U+FFFC, one per
UTF-16 unit; `PlumeEditor.hidden`), not the cells' text. The keyboard reads the text around the
caret through `UITextInput`: with the text there, its predictions offered a cell's words after a
table, and autocorrection could learn text the person never saw in that place. The table's first cell block reserves the
grid's height above itself (`paragraphSpacingBefore`, measured by the grid and kept in
`gridHeights`). Over that space `Decorations` places a `GridView`, for tables on or near the screen only: a scroll
view, sideways for tables wider than the page. Its cells are static text (`CellLabel`), each
measured once per change of its block. The cell being edited gets the editor's one `CellTextView`
(`cellEditor`), moved into that cell over its hidden label (`bindCell`); Tab re-binds it to the
next cell, so the keyboard never moves to another view. A grid lays itself out again only when its
blocks, its width or the bound cell change: a keystroke outside a table touches no table.

- **Typing** in a cell is native, as in the main view: the cell editor's change is copied into the
  hidden text and reported to the engine as `edit` with `applied: true`. A patch is applied to the
  hidden text and to the cell editor when it is on that cell.
- **Keys** a cell sends to the engine (Tab, Shift-Tab, arrows at a cell's edge, Return, all keys
  while `selection.cells`) go through `cellKey`. The keyboard follows the engine's selection into
  the head's cell (`followSelection`). A `cells` selection is tinted and the cell editor's tint goes
  clear, so no caret or highlight shows.
- **A tap** on a cell's text binds the cell editor there, its caret where the finger was.
- **A selection across a table**: a selection made in the page's text that reaches from outside a
  table into its hidden cells comes back from the engine over the whole table (`overTables`), as
  Notes selects; the view takes that answer (`syncSelection`) and tints every cell.
- **Columns**: each cell takes the next free column in its row; a cell spanning rows pushes the
  cells below it on. Columns without a width share what is left; past the page, a column is as
  wide as its widest line.
- **The page scrolls** a cell's caret into view (`reveal`) on typing, on entering a cell and when
  the keyboard comes, since UIKit only does that for its own caret.

What it costs:

- A selection inside a table stays in one cell, or is whole cells; one from outside takes the table.
- Inline objects in a cell are drawn as images, not views.
- Tab takes about 40 ms in the simulator (the long test): 26 ms is UIKit setting the cell editor's
  selection to the next cell's text, 5 ms giving it that text, 3 ms the engine.

TextKit 2 gets its viewport wrong on a page with grids: the hidden cells throw its estimates off,
and its viewport range can start screens above what the view shows. `Decorations` then starts at
the fragment under the area's top (`textLayoutFragment(for:)`), but only then: asking by point lays
the document out up to that point, which made every later keystroke on a long page without tables
six times slower.
