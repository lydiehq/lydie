# Testing the native editor by hand

What the self-test, the conformance replay and the app's probe cannot reach: the real keyboard,
input methods, gestures, VoiceOver and the device itself. Ten minutes on an iPhone (or the simulator
where it says so), most likely to be broken first. Use a Lydie build with `EXPO_PUBLIC_PLUME=1`, or
the proof (`./build.sh -lydie`).

Each line: what to do → what should happen. Note the build and device beside anything that fails.

## What runs without a person

The proof's self-test (`./build.sh -selftest`) covers these through the calls the system makes,
not through the system's own UI. Run it again after changing the simulator with `xcrun simctl ui
<udid> appearance dark`, `... increase_contrast enabled` and `... content_size extra-extra-large`
(it records what it ran under in `timings.deviceLook`). A Japanese keyboard is added with
`xcrun simctl spawn <udid> defaults write -g AppleKeyboards -array "en_US@sw=QWERTY;hw=Automatic"
"ja_JP-Kana@sw=Kana;hw=Automatic"` (the self-test lists the input modes in `timings.inputModes`).

- Japanese in a cell and in a paragraph: marked text and its commit through `UITextInput`, as the
  input method calls it ("a Japanese composition in a cell ends in the cell once", and the
  paragraph step). The candidate bar and the keyboard itself need a person.
- Autocorrection, smart quotes and dashes, the double-space period and a word taken from the
  predictions bar, typed on the simulator's real keyboard into a paragraph and a cell
  (`./uitest.sh`). Other languages, swipe typing and what the phone has learned need a person.
- What VoiceOver is given: heading, checkbox, bullet and object labels, each cell's text. How it
  reads them, and in what order, needs VoiceOver.
- Table borders in the current appearance, text following Dynamic Type, and the self-test as a
  whole at extra-extra-large, and at the largest accessibility size in dark mode with increased
  contrast.
- Undo through the text view's undo manager, which shake and the three-finger gestures call.
- Hardware shortcuts as the adapter names them (`hardwareKey`); a real key press cannot be made
  (`UIKey` has no public initializer).

Needs a person: dictation, shake and three-finger gestures, VoiceOver's reading, scrolling feel,
what a phone's keyboard has learned, and Split View. `uitest.sh` can tap, drag and rotate, so
selection handles, the edit menu, taps on links and rotation could become tests there; none is yet.

## Tables

- [ ] Tap a word in a table cell, type a misspelled word and a space with autocorrect on → the
      correction is made in the cell, the table's saved Markdown has the corrected word.
- [ ] In a cell, accept a word from the predictions bar → it goes into the cell, not the paragraph
      above the table.
- [ ] Hardware keyboard: in a cell, Tab, Tab, Shift-Tab → the caret goes to the next, next and
      previous cell with its text selected; Tab in the last cell adds a row.
- [ ] Hardware keyboard: Shift-ArrowDown at a cell's last line → cells are tinted, no caret; type
      a letter → the tinted cells are emptied and the letter is in the last one.
- [ ] Drag a selection handle from the paragraph above a table down into a cell → the whole table
      is tinted; Copy and paste into Notes gives every cell's text.
- [ ] Put the caret at the start of the line right after a table and look at the predictions bar → no
      words from the table's cells.
- [ ] Type in a cell of a table wider than the screen, past its right edge → the table scrolls
      sideways to keep the caret in view.
- [ ] Japanese keyboard (Kana or Romaji) in a cell: type にほん and pick 日本 → 日本 in the cell, once.

## Typing and input methods

- [ ] Japanese keyboard in a paragraph: type にほんご, pick a candidate, then type `**b**` → the
      candidate is in the text once; the bold rule fires only after the composition ends.
- [ ] Type "teh " with autocorrect on → "the "; Backspace right after the correction → the
      autocorrect bubble offers "teh" back, and the text is what was chosen.
- [ ] Two spaces after a word → ". " as everywhere else on iOS.
- [ ] Dictate a sentence with the microphone key → the words appear where the caret was, in the
      paragraph's style; the page saves them.
- [ ] Type `- ` at the start of a line, then Backspace → a bullet item, then the "- " back as text.

## Selection and the edit menu

- [ ] Double-tap a word, drag both handles across two paragraphs → the highlight follows; the
      handles are where the highlight ends.
- [ ] With text selected, the edit menu's Cut, Copy, Paste, Look Up and Share all work; Paste of
      a bold word copied from Notes stays bold.
- [ ] Long-press and drag the caret (the loupe) across a list marker and a quote bar → the caret
      lands in the text, never on the marker.
- [ ] Tap a divider or an image → it is ringed; Backspace removes it.

## Undo

- [ ] Shake the device after typing a word → "Undo Typing"; Undo removes the word.
- [ ] Three-finger swipe left, then right → undo, then redo.
- [ ] Three-finger pinch on selected text, then spread elsewhere → copy, then paste.

## Hardware keyboard

- [ ] Cmd-B, Cmd-I, Cmd-Shift-8, Cmd-Z, Cmd-Shift-Z → bold, italic, a bullet list, undo, redo; the
      toolbar follows each.
- [ ] Cmd-K on a link → the link sheet with its address; Done changes it.

## Links and pages

- [ ] Tap a wiki link (`[[Roadmap]]`) → that page opens; a link to a missing page warns.
- [ ] Type `[[Road` → the list shows pages with where each lives; tap one → `[[Roadmap]]`.
- [ ] Return in the page's title → the caret goes to the first line of the text.
- [ ] Tap below the last line of a short page → the caret goes to the end of the last line.

## VoiceOver

- [ ] Swipe through a page with a heading, a task and a link → "Heading" is read with its text,
      the task's box as "checked" or "not checked, button", the link as "link".
- [ ] Double-tap the task's box with VoiceOver on → it toggles and is read again with its new state.
- [ ] Swipe onto a table → each cell's text is read in reading order, once, and nothing is read for the
      hidden placeholders under it.

## The device

- [ ] Settings › Accessibility › Larger Text at the largest size → text, markers, checkboxes and
      tables grow; nothing overlaps; a table cell's text wraps inside the cell.
- [ ] Open a page with an image from the web (https) → the image loads in place of its alt text
      and the text below moves down once.
- [ ] Flick through a long page (a few thousand lines) → it scrolls smoothly, markers and tables
      stay on their lines, nothing flickers.
- [ ] Rotate to landscape and back while typing → the caret stays in view; tables re-lay to the width.
- [ ] iPad: open Lydie in Split View and drag the divider → the text and tables re-lay to the new
      width without losing the caret.
- [ ] Dark mode while the page is open → text, fills, table borders and tints switch.
