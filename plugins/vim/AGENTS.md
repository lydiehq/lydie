# AGENTS.md - @lydie/plugin-vim

Built-in plugin: Vim's keys in the editor. Off until turned on in Settings → Plugins
(`optIn`), since it changes what every key does.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus files inside this plugin). `client/scripts/check-boundaries.ts` is
authoritative and runs in CI.

## Rules

- **Vim's lines are blocks.** A line is a textblock, or one row of it where it holds line breaks
  (a code block's newlines, a paragraph's hard breaks). A cell is what the cursor sits on: a
  character or an inline node (a page link, inline math). Everything goes through this model
  (`lines.ts`); nothing assumes the document is plain text.
- **The engine never touches the DOM.** `Vim` (`vim.ts`) takes keys and dispatches transactions
  through a `VimHost`; what needs layout is `host.layout` (`layout.ts`), and the tests run with
  none. Keep new commands testable the same way.
- **Normal mode never types.** Every key without Cmd is taken there, known or not, and typing the
  browser reports another way (`beforeinput`: dictation, an input method) is refused.
- **One undo step per command** (`startUndoStep`); what is typed after `c`, `o` and the like
  joins its command's step, as the editor's history merges adjacent typing.

## What it does

Modes: normal (where the editor starts), insert, visual and visual line. The mode and the keys of
an unfinished command show at the bottom right of the page (`Indicator.tsx`, an editor overlay);
normal mode draws a block cursor (a decoration) in place of the caret.

- Motions: `h j k l`, `w W b B e E`, `0 ^ $`, `gg G`, `{ }`, `f F t T ; ,`, `%`, `Enter + -`,
  with counts. `j` and `k` on their own go by screen lines when the page is laid out (paragraphs
  wrap), keeping their column; after an operator and in visual line mode they are whole lines.
  `{` and `}` go by block; after an operator they stop at the block's edges.
- Operators: `d c y > <` with a motion, a text object (`iw aw iW aW`, `i" a"` and the other
  quotes, `i( a(` and the other brackets, `ib iB`) or doubled (`dd`, `3yy`). `>` and `<` nest
  and lift list items.
- `x X s S D C Y`, `r`, `~`, `J`, `p P`, `o O`, `i a I A`, `u`, `Ctrl-r`, `.` (with what was
  typed), `v V` and, on a selection, `d x c s y p > < ~ u U J o` and text objects.
- `/` opens Find in page, `n` and `N` step through it. `Ctrl-d`/`Ctrl-u` (macOS only: elsewhere
  Ctrl is the app's shortcut key), `zz zt zb`.
- Whole lines are whole blocks: `dd` on a list item removes the item, on a list's last item the
  list; where the document needs the block (its only paragraph, a table cell's) only its text
  goes. A code block's lines are text lines, and all of them together are the block. `p` puts
  blocks beside the innermost thing around the cursor that takes them.
- `o` in a list is a new item, in a code block a new line at the same indentation, after a
  heading a paragraph.
- Text selected with the mouse or Shift+Arrow is a visual selection; a click ends one. A click
  or an arrow key also drops a half-typed command, and in insert mode starts what `.` types
  again. With an
  image, an embed or table cells selected there is no cursor: `j k` leave it, `d y` take it,
  `o O` open a line beside it.
- `:` takes a command line, shown in the indicator: `:w` (nothing to do, pages save as they are
  typed, and it says so), `:q`, `:wq` and `:x` close the tab, `:12` and `:$` go to a line, a
  trailing `!` is ignored. Anything else is "Not a command".
- Settings → Vim (`Settings.tsx`) takes a vimrc, kept in the plugin's storage on this device and
  read per key, so it applies without a reload. `vimrc.ts` reads a subset and reports every line
  it skips (the page lists them), so a vimrc written for Vim can be pasted as it is:
  - `map nmap vmap xmap omap imap`, their `noremap` forms and `unmap`s, with `<leader>`, `<Esc>`,
    `<CR>`, `<Space>`, `<BS>`, `<Tab>`, `<C-x>`, `<lt>`, `<Bar>`; `<silent>` and the like are
    ignored. `let mapleader`. No `<expr>`, no Vim script.
  - `set clipboard=unnamed` (or `unnamedplus`), `set timeoutlen=`.
    A mapping's keys wait for each other for `timeoutlen` (checked when the next key comes: there
    is no timer). In insert mode the keys are typed as they come and taken back when the mapping
    completes (`inoremap jk <Esc>`), so its left side is typed characters only. `noremap` feeds
    its keys past the mappings; `map` through them, twenty deep at most. A key that waits for a
    character (`f`, `r`, the `:` line) is never mapped. `.` repeats the keys a mapping became.
- With `clipboard=unnamed`, every yank and delete is also written to the system clipboard, and
  what was copied elsewhere becomes the register: read when the editor gets focus, only where
  the browser asks at most once (Chromium, the desktop app), and on Cmd+C in the page. In
  Firefox and Safari `p` puts what was yanked or copied in the page; Cmd+V is the clipboard.
- One register and one last change for every page in the window (`createShared`).

Keys (`extension.ts`): the `vim` extension is ahead of every other key handler (priority 1100).
`pressOf` decides what a keydown is: Cmd shortcuts, arrows, Home/End and Shift-Tab are never
Vim's; Option/AltGr with an ASCII character is that character (`{ } [ ] $` on many layouts).
Tab stays the editor's in lists and tables. Escape out of insert mode is a second extension,
`vimEscape`, below the menus that close on Escape and above the editor's own Escape (which
selects the block and is never reached while this plugin is on).

## Not done

Named registers, macros, marks, `:` commands beyond those above (`:s`, ranges), block-wise visual
mode, `*` and `#`, `ge`, `gu`/`gU`/`g~` as operators, counts for `i`/`a`/`o`/`p`/`.`, `ip`/`ap`,
Vim script and plugins, a vimrc file in a folder workspace, and an e2e test.

## Tests

`bun test`: `src/vim.test.ts` types key sequences at an `EditorState` with the Lydie schema and
no DOM; `src/vimrc.test.ts` covers the parser; `src/extension.test.ts` covers `pressOf`.
