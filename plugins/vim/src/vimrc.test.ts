import { expect, test } from "bun:test";

import { parseKeys, parseVimrc } from "./vimrc.ts";

test("keys are written as Vim writes them", () => {
  expect(parseKeys("jk", "\\")).toEqual([{ key: "j" }, { key: "k" }]);
  expect(parseKeys("<leader>w<CR>", ",")).toEqual([{ key: "," }, { key: "w" }, { key: "Enter" }]);
  expect(parseKeys("<C-d>zz<Esc><Space><lt>", "\\")).toEqual([
    { key: "d", ctrl: true },
    { key: "z" },
    { key: "z" },
    { key: "Escape" },
    { key: " " },
    { key: "<" },
  ]);
  expect(parseKeys("<F5>", "\\")).toBeNull();
});

test("map commands go to the modes Vim puts them in", () => {
  const { config, skipped } = parseVimrc(
    ["map a b", "nnoremap <silent> c d", "xmap e f", "inoremap jk <Esc>", "ono g h"].join("\n"),
  );
  expect(skipped).toEqual([]);
  expect(config.maps.n.map((m) => [m.lhs[0]!.key, m.remap])).toEqual([
    ["a", true],
    ["c", false],
  ]);
  expect(config.maps.v.map((m) => m.lhs[0]!.key)).toEqual(["a", "e"]);
  expect(config.maps.o.map((m) => m.lhs[0]!.key)).toEqual(["a", "g"]);
  expect(config.maps.i.map((m) => m.lhs.length)).toEqual([2]);
});

test("a later mapping replaces an earlier one, and unmap removes it", () => {
  const { config } = parseVimrc("nmap a b\nnmap a c\nnmap d e\nnunmap d");
  expect(config.maps.n.length).toBe(1);
  expect(config.maps.n[0]!.rhs).toEqual([{ key: "c" }]);
});

test("the leader is the one set before the mapping", () => {
  const { config } = parseVimrc('nmap <leader>a x\nlet mapleader = "\\<Space>"\nnmap <leader>b x');
  expect(config.maps.n.map((m) => m.lhs[0]!.key)).toEqual(["\\", " "]);
});

test("options: the clipboard and how long a mapping waits", () => {
  const { config, skipped } = parseVimrc("set clipboard=unnamedplus timeoutlen=300\nset number");
  expect(config.clipboard).toBe(true);
  expect(config.timeoutlen).toBe(300);
  expect(skipped).toEqual([{ line: 2, text: "set number", reason: "Unknown option: number" }]);
});

test("what Lydie does not read is skipped and said, never an error", () => {
  const { config, skipped } = parseVimrc(
    ["syntax on", "nnoremap <F5> :make<CR>", "inoremap <C-a> x", "nnoremap <expr> j 'gj'"].join(
      "\n",
    ),
  );
  expect(config.maps.n).toEqual([]);
  expect(config.maps.i).toEqual([]);
  expect(skipped.map((s) => s.line)).toEqual([1, 2, 3, 4]);
});
