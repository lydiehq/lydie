import { expect, test } from "bun:test";

import {
  EditorState,
  getLydieSchema,
  NodeSelection,
  Plugin,
  TextSelection,
} from "@lydie/plugin-api/editor";
import type { JSONContent, ProseMirrorNode, Transaction } from "@lydie/plugin-api/editor";

import { adoptClipboard, applyVim, createShared, INITIAL, modeOf, Vim, vimKey } from "./vim.ts";
import type { KeyPress, Shared } from "./vim.ts";
import { parseVimrc } from "./vimrc.ts";

const schema = getLydieSchema();

const text = (value: string): JSONContent[] => (value ? [{ type: "text", text: value }] : []);
const p = (value: string): JSONContent => ({ type: "paragraph", content: text(value) });
const h = (value: string): JSONContent => ({
  type: "heading",
  attrs: { level: 1 },
  content: text(value),
});
const code = (value: string): JSONContent => ({ type: "codeBlock", content: text(value) });
const ul = (...items: string[]): JSONContent => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [p(item)] })),
});

// The document as lines of text: "# " before a heading, "- " before a list item, a code block
// between ``` fences.
function show(doc: ProseMirrorNode): string {
  const out: string[] = [];
  doc.descendants((node, _pos, parent) => {
    if (!node.isTextblock) return true;
    const mark = node.type.name === "heading" ? "# " : parent?.type.name === "listItem" ? "- " : "";
    out.push(node.type.spec.code ? `\`\`\`${node.textContent}\`\`\`` : mark + node.textContent);
    return false;
  });
  return out.join("|");
}

function editor(blocks: JSONContent[], shared: Shared = createShared(), vimrc = "") {
  const clock = { now: 0 };
  const { config } = parseVimrc(vimrc);
  const written: string[] = [];
  const plugin = new Plugin({
    key: vimKey,
    state: { init: () => INITIAL, apply: (tr, value, _old, next) => applyVim(tr, value, next) },
  });
  let state = EditorState.create({
    doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
    plugins: [plugin],
  });
  // As the app starts: the caret in the first block.
  state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
  const undone: EditorState[] = [];
  const ran: string[] = [];
  const vim = new Vim(
    {
      state: () => state,
      dispatch: (tr) => {
        if (tr.docChanged) undone.push(state);
        state = state.apply(tr);
      },
      undo: () => {
        const before = undone.pop();
        if (before) state = before;
      },
      redo: () => {},
      indent: () => {},
      run: (command) => void ran.push(command),
      layout: null,
      mac: true,
      config: () => config,
      now: () => clock.now,
      clipboard: { write: (value) => void written.push(value) },
    },
    shared,
  );
  const press = (key: string): KeyPress =>
    key.startsWith("<C-") ? { key: key.slice(3, -1), ctrl: true } : { key };
  const api = {
    vim,
    ran,
    // "dw", "<Esc>", "<C-r>", "<CR>".
    keys(sequence: string) {
      for (const key of sequence.match(/<[^>]+>|[\s\S]/gu) ?? []) {
        const name =
          key === "<Esc>"
            ? "Escape"
            : key === "<CR>"
              ? "Enter"
              : key === "<BS>"
                ? "Backspace"
                : key;
        const taken = vim.key(press(name));
        if (name === "Escape" && !taken) vim.escape();
      }
      return api;
    },
    // What typing in insert mode does.
    type(value: string) {
      expect(modeOf(state)).toBe("insert");
      state = state.apply(state.tr.insertText(value));
      return api;
    },
    clock,
    written,
    // A key in insert mode: typed, unless Vim takes it.
    insert(key: string) {
      if (!vim.key({ key })) state = state.apply(state.tr.insertText(key));
      return api;
    },
    get message() {
      return vimKey.getState(state)?.message;
    },
    selectNode(pos: number) {
      state = state.apply(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
      return api;
    },
    at(pos: number) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
      return api;
    },
    apply(make: (state: EditorState) => Transaction) {
      state = state.apply(make(state));
      return api;
    },
    get doc() {
      return show(state.doc);
    },
    get mode() {
      return modeOf(state);
    },
    get state() {
      return state;
    },
    // The text from the cursor to the end of its block.
    get rest() {
      const { $head } = state.selection;
      return $head.parent.textContent.slice($head.parentOffset);
    },
    get selected() {
      return state.doc.textBetween(state.selection.from, state.selection.to, "|");
    },
  };
  return api;
}

test("starts in normal mode, where letters are commands and never text", () => {
  const e = editor([p("hello world")]);
  expect(e.mode).toBe("normal");
  expect(e.vim.key({ key: "q" })).toBe(true);
  expect(e.vim.key({ key: "Enter" })).toBe(true);
  expect(e.doc).toBe("hello world");
});

test("leaves Cmd and unknown Ctrl shortcuts, and every key in insert mode, to the editor", () => {
  const e = editor([p("hello")]);
  expect(e.vim.key({ key: "b", ctrl: true })).toBe(false);
  e.keys("i");
  expect(e.mode).toBe("insert");
  expect(e.vim.key({ key: "d" })).toBe(false);
  expect(e.vim.key({ key: "Enter" })).toBe(false);
  expect(e.vim.key({ key: "[", ctrl: true })).toBe(true);
  expect(e.mode).toBe("normal");
});

test("moves by character, word and line", () => {
  const e = editor([p("one two.three  four"), p(""), p("  five six")]);
  expect(e.keys("w").rest).toBe("two.three  four");
  expect(e.keys("w").rest).toBe(".three  four");
  expect(e.keys("W").rest).toBe("four");
  expect(e.keys("b").rest).toBe("three  four");
  expect(e.keys("B").rest).toBe("two.three  four");
  expect(e.keys("e").rest).toBe("o.three  four");
  expect(e.keys("$").rest).toBe("r");
  expect(e.keys("0").rest).toBe("one two.three  four");
  expect(e.keys("3l").rest).toBe(" two.three  four");
  expect(e.keys("h").rest).toBe("e two.three  four");
  // An empty line is a stop; the next line starts at its first word.
  expect(e.keys("$w").rest).toBe("");
  expect(e.keys("w").rest).toBe("five six");
  expect(e.keys("0").rest).toBe("  five six");
  expect(e.keys("^").rest).toBe("five six");
  expect(e.keys("gg").rest).toBe("one two.three  four");
  expect(e.keys("G").rest).toBe("five six");
  expect(e.keys("{").rest).toBe("  five six");
  expect(e.keys("{").rest).toBe("");
  expect(e.keys("}").rest).toBe("  five six");
});

test("j and k keep their column across shorter lines", () => {
  const e = editor([p("abcdefgh"), p("ab"), p("abcdefgh")]);
  expect(e.keys("5l").rest).toBe("fgh");
  expect(e.keys("j").rest).toBe("b");
  expect(e.keys("j").rest).toBe("fgh");
  expect(e.keys("2k").rest).toBe("fgh");
});

test("finds characters on the line, and again", () => {
  const e = editor([p("a-b-c-d (x [y] z) end")]);
  expect(e.keys("f-").rest).toBe("-b-c-d (x [y] z) end");
  expect(e.keys(";").rest).toBe("-c-d (x [y] z) end");
  expect(e.keys(",").rest).toBe("-b-c-d (x [y] z) end");
  expect(e.keys("tc").rest).toBe("-c-d (x [y] z) end");
  expect(e.keys("2fz").rest).toBe("-c-d (x [y] z) end");
  expect(e.keys("f(%").rest).toBe(") end");
  expect(e.keys("%").rest).toBe("(x [y] z) end");
  expect(e.keys("Fa").rest).toBe("a-b-c-d (x [y] z) end");
});

test("deletes, changes and yanks over a motion", () => {
  const e = editor([p("one two three four five")]);
  expect(e.keys("dw").doc).toBe("two three four five");
  expect(e.keys("d2w").doc).toBe("four five");
  expect(e.keys("u").doc).toBe("two three four five");
  expect(e.keys("wD").doc).toBe("two ");
  expect(e.keys("u0cw").mode).toBe("insert");
  // `cw` keeps the space after the word.
  expect(e.type("2").keys("<Esc>").doc).toBe("2 three four five");
  expect(e.keys("wyeP").doc).toBe("2 threethree four five");
  expect(e.keys("$x").doc).toBe("2 threethree four fiv");
  expect(e.keys("X").doc).toBe("2 threethree four fv");
  // From a one-letter word, `e` is the end of the next one.
  expect(e.keys("0de").doc).toBe(" four fv");
  expect(e.keys("dfr").doc).toBe(" fv");
  expect(e.keys("$dw").doc).toBe(" f");
  expect(e.keys("d0").doc).toBe("f");
});

test("a deleting word does not reach into the next line", () => {
  const e = editor([p("one two"), p("three")]);
  expect(e.keys("wdw").doc).toBe("one |three");
  expect(e.keys("d}").doc).toBe("one|three");
});

test("works on text objects", () => {
  const e = editor([p('say "hello there" (a [b] c) now')]);
  expect(e.at(7).keys('di"').doc).toBe('say "" (a [b] c) now');
  expect(e.keys("u").at(7).keys('da"').doc).toBe("say  (a [b] c) now");
  expect(e.keys("u").at(7).keys("diw").doc).toBe('say " there" (a [b] c) now');
  expect(e.keys("u").at(7).keys("daw").doc).toBe('say "there" (a [b] c) now');
  expect(e.keys("u").at(24).keys("di[").doc).toBe('say "hello there" (a [] c) now');
  expect(e.keys("u").at(24).keys("dib").doc).toBe('say "hello there" () now');
  expect(e.keys("u").at(24).keys("ca(").type("x").keys("<Esc>").doc).toBe(
    'say "hello there" x now',
  );
  expect(e.at(2).keys('ci"').type("hi").keys("<Esc>").doc).toBe('say "hi" x now');
});

test("whole lines are whole blocks", () => {
  const e = editor([p("one"), h("two"), ul("a", "b"), p("three")]);
  expect(e.keys("jdd").doc).toBe("one|- a|- b|three");
  expect(e.keys("p").doc).toBe("one|- a|# two|- b|three");
  expect(e.keys("u").doc).toBe("one|- a|- b|three");
  // A list item is put back as one, and a list goes with its last item.
  expect(e.keys("yyjp").doc).toBe("one|- a|- b|- a|three");
  expect(e.keys("ggjd2j").doc).toBe("one|three");
  expect(e.keys("P").doc).toBe("one|- a|- b|- a|three");
  expect(e.keys("ggdG").doc).toBe("");
  expect(e.state.doc.childCount).toBe(1);
  expect(e.keys("P").doc).toBe("one|- a|- b|- a|three|");
});

test("dd lands on the next line's first word, whatever the deleted line's indentation", () => {
  const e = editor([p("    one"), p("two"), p("  three")]);
  expect(e.keys("$dd").rest).toBe("two");
  expect(e.keys("dd").rest).toBe("three");
});

test("3dd, cc and S", () => {
  const e = editor([p("one"), p("two"), p("three"), p("four")]);
  expect(e.keys("j2dd").doc).toBe("one|four");
  expect(e.keys("cc").type("x").keys("<Esc>").doc).toBe("one|x");
  expect(e.keys("ggS").type("y").keys("<Esc>").doc).toBe("y|x");
  expect(e.keys("Vjc").type("z").keys("<Esc>").doc).toBe("z");
});

test("a code block's lines are lines", () => {
  const e = editor([p("top"), code("a = 1\n  b = {\n    c\n  }\nend")]);
  expect(e.keys("jj").rest).toBe("  b = {\n    c\n  }\nend");
  expect(e.keys("dd").doc).toBe("top|```a = 1\n    c\n  }\nend```");
  expect(e.keys("p").doc).toBe("top|```a = 1\n    c\n  b = {\n  }\nend```");
  expect(e.keys("$%").rest.startsWith("}")).toBe(true);
  expect(e.keys("Gdd").doc).toBe("top|```a = 1\n    c\n  b = {\n  }```");
  expect(e.keys("kkO").type("x").keys("<Esc>").doc).toBe(
    "top|```a = 1\n    x\n    c\n  b = {\n  }```",
  );
  expect(e.keys("o").type("y").keys("<Esc>").doc).toBe(
    "top|```a = 1\n    x\n    y\n    c\n  b = {\n  }```",
  );
  // Lines of code put into prose are paragraphs.
  expect(e.keys("yyggp").doc.startsWith("top|    y|```")).toBe(true);
  expect(e.keys("jdip").mode).toBe("normal");
  // The whole block goes when all its lines do.
  expect(e.keys("ggjjVGd").doc).toBe("top|    y");
});

test("opens lines, in lists as items", () => {
  const e = editor([h("title"), ul("a", "b")]);
  expect(e.keys("o").type("x").keys("<Esc>").doc).toBe("# title|x|- a|- b");
  expect(e.keys("ggO").type("y").keys("<Esc>").doc).toBe("y|# title|x|- a|- b");
  expect(e.keys("Go").type("c").keys("<Esc>").doc).toBe("y|# title|x|- a|- b|- c");
  expect(e.keys("kO").type("d").keys("<Esc>").doc).toBe("y|# title|x|- a|- d|- b|- c");
});

test("inserts with i, a, I and A, and Escape steps back", () => {
  const e = editor([p("  abc")]);
  expect(e.keys("$i").type("1").keys("<Esc>").doc).toBe("  ab1c");
  expect(e.rest).toBe("1c");
  expect(e.keys("a").type("2").keys("<Esc>").doc).toBe("  ab12c");
  expect(e.keys("I").type("3").keys("<Esc>").doc).toBe("  3ab12c");
  expect(e.keys("A").type("4").keys("<Esc>").doc).toBe("  3ab12c4");
});

test("joins, replaces and swaps case", () => {
  const e = editor([p("one"), p("two"), ul("three"), code("a\n  b")]);
  expect(e.keys("J").doc).toBe("one two|- three|```a\n  b```");
  expect(e.rest).toBe(" two");
  expect(e.keys("J").doc).toBe("one two three|```a\n  b```");
  expect(e.keys("0rO").doc).toBe("One two three|```a\n  b```");
  expect(e.keys("3~").doc).toBe("oNE two three|```a\n  b```");
  expect(e.keys("2rx").doc).toBe("oNExxwo three|```a\n  b```");
  expect(e.keys("jJ").doc).toBe("oNExxwo three|```a b```");
});

test("repeats the last change with what was typed", () => {
  const e = editor([p("one two three four")]);
  expect(e.keys("dw.").doc).toBe("three four");
  expect(e.keys("cw").type("x").keys("<Esc>w.").doc).toBe("x x");
  expect(e.keys("A").type("!").keys("<Esc>0.").doc).toBe("x x!!");
  expect(e.keys("x.").doc).toBe("x x");
  // A move in between does not change what is repeated.
  expect(e.keys("0x$.").doc).toBe(" ");
});

test("visual mode selects cells, the one under the cursor too", () => {
  const e = editor([p("one two three"), p("four")]);
  expect(e.keys("v").mode).toBe("visual");
  expect(e.selected).toBe("o");
  expect(e.keys("e").selected).toBe("one");
  expect(e.keys("w").selected).toBe("one t");
  expect(e.keys("o").selected).toBe("one t");
  expect(e.keys("l").selected).toBe("ne t");
  expect(e.keys("d").doc).toBe("owo three|four");
  expect(e.mode).toBe("normal");
  expect(e.keys("wviw").selected).toBe("three");
  expect(e.keys("y").mode).toBe("normal");
  expect(e.keys("0P").doc).toBe("threeowo three|four");
  expect(e.keys("vj").selected).toBe("eowo three|four");
  expect(e.keys("<Esc>").mode).toBe("normal");
  expect(e.keys("0veU").doc).toBe("threeowo three|FOUR");
});

test("visual line mode takes whole lines", () => {
  const e = editor([p("one"), p("two"), p("three")]);
  expect(e.keys("lVj").selected).toBe("one|two");
  expect(e.mode).toBe("visual-line");
  expect(e.keys("y").mode).toBe("normal");
  expect(e.keys("Gp").doc).toBe("one|two|three|one|two");
  expect(e.keys("ggVjd").doc).toBe("three|one|two");
  expect(e.keys("Vp").doc).toBe("one|two|one|two");
  // The replaced line is in the register now.
  expect(e.keys("Gp").doc).toBe("one|two|one|two|three");
  expect(e.keys("v").mode).toBe("visual");
  expect(e.keys("V").mode).toBe("visual-line");
  expect(e.keys("V").mode).toBe("normal");
});

test("puts over a selection", () => {
  const e = editor([p("one two three")]);
  expect(e.keys("yiwwviwp").doc).toBe("one one three");
  expect(e.keys("wviwp").doc).toBe("one one two");
});

test("text selected with the mouse is a visual selection", () => {
  const e = editor([p("one two three")]);
  const { state } = e;
  const next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 5, 8)));
  expect(modeOf(next)).toBe("visual");
});

test("a click collapses a visual selection back to normal mode", () => {
  const e = editor([p("one two three")]);
  e.keys("ve");
  const { state } = e;
  const next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
  expect(modeOf(next)).toBe("normal");
});

test("a count and a half-typed command show while they wait, and Escape drops them", () => {
  const e = editor([p("one two three")]);
  e.keys("2d");
  expect(vimKey.getState(e.state)?.pending).toBe("2d");
  e.keys("<Esc>");
  expect(vimKey.getState(e.state)?.pending).toBe("");
  expect(e.keys("w").rest).toBe("two three");
});

test("a click drops a half-typed command and the column j and k kept to", () => {
  const e = editor([p("abcdefgh"), p("ab"), p("abcdefgh")]);
  expect(e.keys("5lj").rest).toBe("b");
  expect(e.at(11).keys("j").rest).toBe("abcdefgh");
  e.keys("2d").at(3);
  expect(vimKey.getState(e.state)?.pending).toBe("");
  expect(e.keys("w").doc).toBe("abcdefgh|ab|abcdefgh");
  e.keys("f").at(5);
  expect(e.keys("a").mode).toBe("insert");
});

test("after the cursor moves in insert mode, . types what was typed since", () => {
  const e = editor([p("one two")]);
  e.keys("A").type("!").at(1).type("?").keys("<Esc>");
  expect(e.doc).toBe("?one two!");
  expect(e.keys("$.").doc).toBe("?one two!?");
});

test("a visual selection deleted another way is normal mode", () => {
  const e = editor([p("one two three")]);
  expect(e.keys("ve").mode).toBe("visual");
  expect(e.apply((state) => state.tr.deleteSelection()).mode).toBe("normal");
  expect(e.doc).toBe(" two three");
});

test("the register and the last change are shared between editors", () => {
  const shared = createShared();
  const first = editor([p("one two")], shared);
  const second = editor([p("three")], shared);
  first.keys("yiw");
  expect(second.keys("P").doc).toBe("onethree");
  first.keys("x");
  // The cursor is on the last cell put.
  expect(second.keys(".").doc).toBe("onthree");
});

test("/ and n go to find in page", () => {
  const e = editor([p("one")]);
  e.keys("/nN");
  expect(e.ran).toEqual(["find", "find-next", "find-previous"]);
});

test("an inline node is one cell", () => {
  const link = { type: "wikiLink", attrs: { target: "Page" } };
  const e = editor([{ type: "paragraph", content: [...text("a "), link, ...text(" b")] }]);
  expect(e.keys("wx").state.doc.firstChild!.childCount).toBe(1);
  expect(e.doc).toBe("a  b");
  expect(e.keys("P").state.doc.firstChild!.childCount).toBe(3);
});

test("in visual line mode j takes the next line", () => {
  const e = editor([p("one"), p("two"), p("three")]);
  expect(e.keys("Vjj").selected).toBe("one|two|three");
  expect(e.keys("k").selected).toBe("one|two");
  expect(e.keys(">").mode).toBe("normal");
});

test("a selected block is left with j and k, deleted with d, and o opens a line under it", () => {
  const e = editor([p("one"), { type: "horizontalRule" }, p("two")]);
  expect(e.selectNode(5).mode).toBe("normal");
  expect(e.vim.key({ key: "q" })).toBe(true);
  expect(e.keys("j").rest).toBe("two");
  expect(e.selectNode(5).keys("k").rest).toBe("e");
  expect(e.selectNode(5).keys("o").type("x").keys("<Esc>").doc).toBe("one|x|two");
  expect(e.state.doc.childCount).toBe(4);
  expect(e.selectNode(5).keys("d").state.doc.childCount).toBe(3);
});

test("jk leaves insert mode when it is set to, and types as text when it is slow", () => {
  const e = editor([p("abc")], createShared(), "inoremap jk <Esc>");
  e.keys("A").insert("j").insert("k");
  expect(e.mode).toBe("normal");
  expect(e.doc).toBe("abc");
  e.keys("A").insert("j");
  e.clock.now += 1500;
  e.insert("k");
  expect(e.mode).toBe("insert");
  expect(e.doc).toBe("abcjk");
  // Only the pair leaves: "jjk" keeps its first j.
  e.insert("j").insert("j").insert("k");
  expect(e.mode).toBe("normal");
  expect(e.doc).toBe("abcjkj");
});

test("without the setting, j and k are only letters in insert mode", () => {
  const e = editor([p("")]);
  e.keys("i").insert("j").insert("k");
  expect(e.mode).toBe("insert");
  expect(e.doc).toBe("jk");
});

test(": takes a command line: :w changes nothing, :q closes the tab, a number is a line", () => {
  const e = editor([p("one"), p("two"), p("  three")]);
  e.keys(":w");
  expect(vimKey.getState(e.state)?.pending).toBe(":w");
  expect(e.keys("<CR>").doc).toBe("one|two|  three");
  expect(e.message).toBe("Pages save as you type");
  expect(e.rest).toBe("one");
  expect(e.keys("l").message).toBe("");
  expect(e.keys(":3<CR>").rest).toBe("three");
  expect(e.keys(":1<CR>").rest).toBe("one");
  expect(e.keys(":$<CR>").rest).toBe("three");
  expect(e.keys(":wq<CR>:q!<CR>:x<CR>").ran).toEqual(["close", "close", "close"]);
  expect(e.keys(":foo<CR>").message).toBe("Not a command: foo");
  // Backspace edits the line and, on an empty one, leaves it; so does Escape.
  expect(vimKey.getState(e.keys(":qx").keys("<BS>").state)?.pending).toBe(":q");
  expect(vimKey.getState(e.keys("<BS><BS>").state)?.pending).toBe("");
  expect(vimKey.getState(e.keys(":q<Esc>").state)?.pending).toBe("");
  expect(e.ran.length).toBe(3);
});

test("mappings from a vimrc: a leader, a motion for operators too, and one that maps on", () => {
  const e = editor(
    [p("  one two three"), p("four")],
    createShared(),
    `" comments and blank lines are fine

let mapleader = " "
nnoremap <leader>d dd
noremap H ^
noremap L $
nmap Q Hx
nnoremap Y y$`,
  );
  expect(e.keys("L").rest).toBe("e");
  expect(e.keys("H").rest).toBe("one two three");
  expect(e.keys("wdH").doc).toBe("  two three|four");
  expect(e.keys("$Q").doc).toBe("  wo three|four");
  expect(e.keys("wYP").doc).toBe("  wo threethree|four");
  e.keys(" ");
  expect(vimKey.getState(e.state)?.pending).toBe(" ");
  expect(e.keys("d").doc).toBe("four");
});

test("keys that start a mapping but do not finish it do what they always did", () => {
  const e = editor([p("one two three")], createShared(), "nnoremap gw dw\nnnoremap g dd");
  // `gg` is no mapping: the shorter `g` one runs, then `g` starts over.
  expect(e.keys("wgw").doc).toBe("one three");
  e.keys("g");
  e.clock.now += 2000;
  expect(e.keys("l").doc).toBe("");
});

test("an insert-mode mapping can type, and leave what it does not match alone", () => {
  const e = editor([p("")], createShared(), "inoremap ;; <Esc>A!<Esc>\nimap jj <Esc>");
  e.keys("i").insert("a").insert(";").insert("b");
  expect(e.doc).toBe("a;b");
  e.insert(";").insert(";");
  expect(e.doc).toBe("a;b!");
  expect(e.mode).toBe("normal");
});

test("a mapping to a : command runs it", () => {
  const e = editor([p("one")], createShared(), "nnoremap <leader>q :q<CR>\nnnoremap ZZ :wq<CR>");
  expect(e.keys("\\qZZ").ran).toEqual(["close", "close"]);
});

test("with clipboard=unnamed, yanks go to the clipboard and what was copied elsewhere is put", () => {
  const shared = createShared();
  const e = editor([p("one two"), p("three")], shared, "set clipboard=unnamed");
  e.keys("yiw");
  expect(e.written).toEqual(["one"]);
  e.keys("jyy");
  expect(e.written).toEqual(["one", "three\n"]);
  // Reading back what Vim wrote keeps the register as it was, blocks and all.
  adoptClipboard(shared, "three\n");
  expect(shared.register?.slice).not.toBeNull();
  adoptClipboard(shared, "from elsewhere");
  expect(e.keys("ggP").doc).toBe("from elsewhereone two|three");
  adoptClipboard(shared, "a\nb");
  expect(e.keys("$p").doc).toBe("from elsewhereone twoa|b|three");
  expect(editor([p("one")]).keys("yy").written).toEqual([]);
});
