# Moving the web editor onto Plume's preset

The web editor is TipTap 3. Its typing rules, most of its keys and most of its editing commands
now come from `@lydie/plume`'s `lydiePreset`, the same definitions the native editors run,
installed into TipTap's view by `@lydie/plume-web` (`src/extensions/plume.ts`). This file says
what moved, what did not and why, and where the two still disagree.

## What runs through the preset

- Typing rules, all of them: block rules (`#`…`######`, `-`/`+`/`*`, `1.`, `[ ]`/`[x]`/`[]`,
  `>`, `"`, ` ``` `/`~~~`, `---`, `[!kind]±`, `$$`, `[^1]:`, `:::name`, `![[x]]`), mark and
  inline rules (`**`/`__`, `*`/`_`, `~~`, `~`, `==`, `` ` ``, `[[…]]`, `$x$`, `[^1]`) and
  `![alt](src)`. Rules never fire in inline code, Return runs the rules that take in a newline,
  Backspace right after a rule takes it back (with the trailing paragraph it brought), and each
  rule is its own undo step.
- Keys: marks (Mod-b, Mod-i, Mod-Shift-s, Mod-e, Mod-Shift-h), undo and redo, Shift-Return,
  Notion's block types (Mod-Alt-0…8, Ctrl-Shift-0…6 off macOS), Mod-Shift-7/8/9, Mod-Shift-b,
  Mod-Alt-c, Mod-Alt-t, Mod-a, Mod-Enter, Mod-d, Mod-Shift-ArrowUp/Down, Mod-k (with a host link
  editor), and Enter, Backspace, Delete, Tab, Shift-Tab: lists, quotes, code blocks, toggles,
  callout edges, a selected node, and blocks selected as blocks.
- Commands, as thin calls into the preset's (`plumeCommand`): `toggleBold`, `toggleItalic`,
  `toggleStrike`, `toggleCode`, `toggleHighlight`, `undo`, `redo`, `turnIntoText`,
  `toggleFoldableCallout`, `toggleAllCallouts`, `turnInto(type, range?)` (the block menu and `/`
  menu), `duplicateBlock`, `moveBlock`, `activateBlock`, `insertWikiLink`, `insertEmbed`,
  `insertMathInline`, `setMathBlock`, `insertFootnoteReference`. The functions `turnInto`,
  `canTurnInto`, `canTurnRangeInto`, `turnIntoTargets` and `turnIntoTypeOf` are the preset's.
- Host requests: Mod-Enter beside a wiki link and Mod-k reach `onOpenWikiLink` and `onOpenLink`
  as the preset's requests (plume-web's `onRequest`).
- Plain-text paste: the preset's (`paste`), after TipTap's own paste handlers, which see a real
  slice: a URL pasted over a selection still links it, Markdown paste rules still apply.
- The trailing empty paragraph and keeping the caret out of a closed toggle's hidden blocks: the
  preset's plugins. TipTap's TrailingNode is off.
- Toolbar state: `markActions` and the H4/H5 actions read the preset's format state
  (`editorFormat`). A mark shows as on when it covers the whole selection, as TipTap's
  `isActive` had it.

The preset is made with `lydiePreset(schema, { fold: "editor", mac, blocks })`: folds are written
`open`/`closed`, and `blocks` hands it the web's own selections of whole blocks
(`BlockSelection`, and a table with all its cells selected), so Mod-d, Mod-Shift-Arrow and Tab
act on them and keep them.

How it is wired: TipTap runs keymaps by priority and, at equal priority, by place in the
extension list. Each family of keys has a router that hands the key to the preset at the place
the TipTap bindings it replaced had. Menus, block selection's other keys, column bars and a
selected table still get their keys first. The preset's own plugin sits last and handles typed
text and paste.

## What still runs through TipTap, and why

- Node views, the `/`, `[[` and `+` menus, the drag handle, block selection's drawing, the
  marquee and its Shift-Arrow/Arrow/Enter/Backspace keys, column and table resizing, the drop
  line, collaboration and carets: they need the DOM or TipTap's React parts.
- HTML paste: ProseMirror's parser with TipTap's parse rules, and `paste-into-line.ts`.
- Mod-Alt-9 and `insertSubPage`: they wait for the host to create a page.
- Escape (`EscapeSelectsBlock`), and the arrow keys (math, caret below a container, past a closed
  toggle, from a selected inline node): they measure the DOM (`endOfTextblock`, coordinates).
  The preset has its own versions for native views.
- Tab on a selected table (`indent-handler.ts`): it puts the caret in the first cell; the
  preset's Tab on selected blocks leaves a table alone.
- The callout commands (`setCallout`, `toggleCallout`, `unsetCallout`) and `setDirective`: the
  preset's `callout` lifts out of any callout where `toggleCallout` compares attributes, and its
  `directive` drops the directive's attributes.
- `openLinkEditor`, `setFold`: host calls and a plain attribute change, no editing logic.
- Autolinking while typing: TipTap's Link.

## Differences from the old TipTap code

Each is a test in `src/extensions/plume.test.ts` or `block-selection.test.ts`. The preset now
does what TipTap did ("as TipTap did"): a mark key on a partly marked selection marks all of it,
Shift-Return leaves a code block, Return keeps the line's marks, taking a rule back removes the
trailing paragraph it brought, rules do not fire in inline code, "```ts" then Return makes a code
block, Mod-z right after a rule takes only the rule back.

Still different (`it.failing` under "still differs from TipTap", asserting what TipTap and
ProseMirror did):

- Plain text pasted over several lines keeps its blank lines as empty paragraphs; ProseMirror
  dropped them.
- Plain text pasted over several lines does not take the marks at the caret; ProseMirror's did.
- Shift-Tab on blocks selected as blocks, with nothing to lift, goes on to the host (the page's
  title); the editor used to take it and do nothing.

Not covered by a test:

- Enter, Backspace and Tab around toggles used to run before the `/` and `[[` menus; they now
  run after, so an open menu gets them.
- Mod-Enter beside a wiki link in an editor without `onOpenWikiLink` asks for nothing and does
  nothing; it used to fold the callout around it instead. Every host the app has passes one.
- Tests that press a key through TipTap's `keyboardShortcut` command miss what the key asks of
  the host: the command keeps only document steps. `extensions.test.ts` "calls the host's link
  editor on Mod-k" presses a real keydown for that reason.

## What is left

What `@lydie/plume` would need for the rest to move:

- Plain paste as ProseMirror did it (blank lines dropped, the caret's marks kept), or a decision
  that the native editors' paste is the one.
- Shift-Tab on selected blocks with nothing to lift: taken, as the editor did, or a decision.
- `callout` with TipTap's `toggleWrap` rule (lift only from a callout with the same attributes),
  and `directive` keeping the attributes it is given.
- A Tab for a selected table (the caret into its first cell) through `SelectedBlocks`, so
  `indent-handler.ts` goes.
- Escape and the arrow keys as the web needs them, with the DOM measurements left to the host
  (a "can the caret leave the line" question plume-web answers with `endOfTextblock`).
- Mod-Alt-9 and `insertSubPage` as requests that the host answers with a page to link.
