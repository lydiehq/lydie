# Moving the web editor onto Plume's preset

The web editor is TipTap 3. Its typing rules and most of its keys now come from
`@lydie/plume`'s `lydiePreset`, the same definitions the native editors run, installed into
TipTap's view by `@lydie/plume-web` (`src/extensions/plume.ts`). This file says what moved, what
did not and why, and where the two disagree.

## What runs through the preset

- Block typing rules: `#`…`######`, `-`/`+`/`*`, `1.`, `[ ]`/`[x]`/`[]`, `>`, `"`, ` ``` `/`~~~`,
  `---`, `[!kind]±`, `$$`, `[^1]:`, `:::name`, `![[x]]` (embed).
- Mark and inline typing rules: `**`/`__`, `*`/`_`, `~~`, `~`, `==`, `` ` ``, `[[…]]`, `$x$`,
  `[^1]`. Backspace right after a rule takes it back.
- Marks by key (Mod-b, Mod-i, Mod-Shift-s, Mod-e, Mod-Shift-h), undo and redo (Mod-z,
  Mod-Shift-z, Mod-y), Shift-Return.
- Notion's block types by key (Mod-Alt-0…8, Ctrl-Shift-0…6 off macOS), Mod-Shift-7/8/9,
  Mod-Shift-b, Mod-Alt-c, Mod-Alt-t, Mod-a.
- Enter, Backspace, Delete, Tab and Shift-Tab: lists, quotes, code blocks, toggles (Enter in a
  toggle's line, Backspace unwrapping it, Tab into and Shift-Tab out of it), Backspace and
  Delete across a callout's edge, Tab on a selected node (LYD-378).
- Commands: `toggleBold`, `toggleItalic`, `toggleStrike`, `toggleCode`, `toggleHighlight`,
  `undo`, `redo`, `turnIntoText`, `toggleFoldableCallout`, `toggleAllCallouts` call the preset's.
- Toolbar state: `markActions` and the H4/H5 actions read the preset's format state
  (`editorFormat`).

Deleted: `callout-edges.ts`, `toggle-indent.ts`, `input-rules.ts`, the keys in `toggle.ts`, most of
`indent-handler.ts` and `notion-shortcuts.ts`, and every `addInputRules` in the Lydie nodes.

How it is wired: TipTap runs keymaps by priority and, at equal priority, by place in the
extension list. Each family of keys has a router that hands the key to the preset at the place
the TipTap bindings it replaced had. Menus, block selection, column bars and a selected table
still get their keys first. The preset's own plugin sits last and only handles typed text.

## What still runs through TipTap, and why

- Node views, the `/`, `[[` and `+` menus, the drag handle, block selection and the marquee,
  column and table resizing, the drop line, collaboration and carets: they need the DOM or
  TipTap's React parts. A preset has no place for them.
- HTML paste and plain-text paste. The preset's plain paste hands every other plugin an empty
  slice, so a URL pasted over a selection no longer became a link and Markdown paste rules saw
  nothing. It is switched off here.
- `turnInto(type, range)` and `canTurnRangeInto`: the block menu and `/` items turn a given range,
  and the preset's `turnInto` only takes the selection. So two ports of "Turn into" are in use:
  the preset's (Mod-Alt-7 and the digit keys) and `turn-into.ts` (menus).
- Mod-Enter (`activateBlock`): it also follows a wiki link at the caret through the host's
  `onOpenWikiLink`. The preset cannot call out to the host.
- Mod-d and Mod-Shift-ArrowUp/Down (`duplicateBlock`, `moveBlock`): with blocks selected
  (`BlockSelection`) or a whole table (`CellSelection`) they act on those. The preset knows
  neither and would turn them into a text selection.
- Mod-Alt-9 and `insertSubPage`: they wait for the host to create a page.
- Escape, Mod-k, arrow keys (math, caret below a container, closed toggles, inline atoms):
  DOM measurements or host callbacks.
- The image rule `![alt](src)`, autolinking, and the callout, wiki link, math, footnote and
  directive insert commands: the preset has no image rule; the rest were not in this move.
- Tab on a selected table (`indent-handler.ts`): the preset cannot see a `CellSelection`.

## Differences from the old TipTap code

Each is a test in `src/extensions/plume.test.ts`. Fixed here, around the preset ("around the
preset"):

- The preset wrote a typed fold as `+`/`-`; this schema keeps `open`/`closed`. The callout rule
  is adapted, and a plugin rewrites any `+`/`-` fold the preset creates (Mod-Alt-7). Shown by
  `extensions.test.ts` "`> [!tip]- `" and `notion-shortcuts.test.ts` "Mod-Alt-7".
- Rules fired inside inline code. "leaves Markdown typed in inline code as text".
- Rules did not run on Return ("```ts" then Return). "runs rules that end in a newline on Return".
- Backspace could not take a rule back once TipTap's trailing paragraph followed it. "takes a
  rule back on Backspace although the trailing paragraph followed it".
- A URL pasted over text was not linked (the preset's plain paste). "links the selection a
  plain-text URL is pasted over".
- Mod-z right after a rule undid the typed text too ("# " gone, not back as text): the preset
  dispatches the rule right after the typed text and the histories merged them; TipTap closed the
  history before a rule. "takes only the rule back on Mod-z right after it".

Still different (`it.failing`, asserting what TipTap did):

- Mod-b (and `toggleBold` etc.) on a partly bold selection removes bold; TipTap made all of it
  bold. The toolbar now agrees with the preset: a mark anywhere in the selection shows as on.
- Shift-Return in a code block types a newline; TipTap left the block.
- Return does not carry the marks the line ends with to the next line; TipTap kept them.
- Taking a rule back leaves the trailing paragraph; TipTap removed it too.

Not covered by a test: Enter, Backspace and Tab around toggles used to run before the `/` and
`[[` menus; they now run after, so an open menu gets them. Delete across a callout's edge now runs
after the list keymap's Delete instead of before it.

## What is left

What `@lydie/plume` must provide before the next families can move:

- A fold form: `lydiePreset(schema, { fold: "open-closed" })` or reading it from the schema, so
  the callout rule, `callout`, `turnInto` and Enter in a toggle write this schema's form.
- Rules guarded against code marks in `runInputRules` (the Session has the same bug), rules run on
  Return as a typed newline, and rule undo that survives an appended transaction (plume-web
  `apply` should keep `ruled` when `tr.getMeta("appendedTransaction")`).
- A rule as its own undo step: plume-web's `applyRules` should close the history (and stop the
  Yjs undo manager's capture) before dispatching the rule, as TipTap did; then
  `ruleUndoStep` in `plume.ts` goes.
- `markRule`/toggles that add a mark to a partly marked selection, Enter that keeps marks,
  Shift-Return that leaves a code block (or a decision that the preset's behaviour is the one).
- `turnInto` with a range argument, and `canTurnInto`/`canTurnRangeInto` exported.
- A way to act on a selection the preset does not know: a `blockRange(state)` hook (or
  `Selection.map` in `shifted`) so `duplicateBlock`, `moveBlock` and Tab keep a `BlockSelection` or
  `CellSelection`.
- Outgoing requests (being added) for Mod-Enter on a wiki link, Mod-Alt-9 and `insertSubPage`.
- The `{ mac }` option (being added): the preset binds Ctrl-Shift digits on Apple keyboards too;
  the routers here leave them out on macOS.
- Exports instead of copies: `runInputRules`, the rule undo and the named rules (the editor finds
  the callout rule by its pattern), and a plain-paste hook the host can turn off.
- `formatState` reading `preset.undo` (with Yjs, `canUndo` is always false).
- An image rule `![alt](src)`, and preset commands taking the editor's argument shapes for the
  insert commands (`insertFootnoteReference("a")` takes a string here).
