// Vim's modes and commands for one editor. Keys come in through `key`; what they do is
// transactions on the editor. Nothing here touches the DOM: what needs layout (moving by screen
// lines, scrolling) is asked of `host.layout`, and tests run without one.
import { NodeSelection, PluginKey, startUndoStep, TextSelection } from "@lydie/plugin-api/editor";
import type { EditorState, ProseMirrorNode, Slice, Transaction } from "@lydie/plugin-api/editor";

import {
  adjacentLine,
  cellEnd,
  cellIndex,
  cellPos,
  cursorIndex,
  firstLine,
  firstNonBlank,
  isChar,
  isSpace,
  lastLine,
  lineAt,
  lineText,
  OBJECT,
  snap,
} from "./lines.ts";
import type { Line } from "./lines.ts";
import { findChar, lineSteps, motion, textObject } from "./motions.ts";
import type { CharFind, Target } from "./motions.ts";
import {
  cellBefore,
  clearLines,
  deleteLines,
  endOfCell,
  lineRange,
  putChars,
  putLines,
  yankChars,
  yankLines,
} from "./ranges.ts";
import type { Register } from "./ranges.ts";
import { sameKeys, startsWithKeys } from "./vimrc.ts";
import type { KeyPress, MapMode, Mapping, VimConfig } from "./vimrc.ts";

export type { KeyPress } from "./vimrc.ts";

export type Mode = "normal" | "insert" | "visual" | "visual-line";

export type VimState = {
  mode: Mode;
  // Visual line mode: the cells its two ends are on (the selection itself covers whole lines).
  lines: { anchor: number; head: number } | null;
  // Where typing started in insert mode, to know what was typed when it ends.
  insertStart: number | null;
  // The keys of a command not finished yet ("2d"), for the mode indicator.
  pending: string;
  // What the last `:` command had to say.
  message: string;
  // How many times the cursor moved without Vim (a click, an arrow key): a command half typed
  // before such a move is dropped.
  moves: number;
};

export const vimKey = new PluginKey<VimState>("vim");

export const INITIAL: VimState = {
  mode: "normal",
  lines: null,
  insertStart: null,
  pending: "",
  message: "",
  moves: 0,
};

export function applyVim(tr: Transaction, value: VimState, next: EditorState): VimState {
  let state = value;
  if (tr.docChanged && (state.lines || state.insertStart !== null)) {
    state = {
      ...state,
      lines: state.lines && {
        anchor: tr.mapping.map(state.lines.anchor),
        head: tr.mapping.map(state.lines.head),
      },
      insertStart: state.insertStart === null ? null : tr.mapping.map(state.insertStart, -1),
    };
  }
  const patch = tr.getMeta(vimKey) as Partial<VimState> | undefined;
  if (patch) return { ...state, ...patch };
  if (tr.selectionSet && !tr.docChanged) {
    state = { ...state, moves: state.moves + 1, pending: "" };
    // What `.` types again is what was typed after the cursor last moved.
    if (state.mode === "insert") return { ...state, insertStart: next.selection.head };
  }
  // The selection changed some other way (a click, Shift+Arrow, a paste over it): a visual mode
  // follows it.
  if (state.mode === "normal") {
    if (tr.selectionSet && !next.selection.empty && selectsText(next)) {
      return { ...state, mode: "visual" };
    }
    return state;
  }
  const visual = state.mode === "visual" || state.mode === "visual-line";
  if (visual && (tr.selectionSet || tr.docChanged)) {
    if (next.selection.empty) return { ...state, mode: "normal", lines: null };
    if (state.mode === "visual-line" && tr.selectionSet && !tr.docChanged) {
      return { ...state, mode: "visual", lines: null };
    }
  }
  return state;
}

const selectsText = (state: EditorState) => {
  const { selection } = state;
  return (
    selection instanceof TextSelection ||
    (selection instanceof NodeSelection && selection.node.isInline)
  );
};

export function modeOf(state: EditorState): Mode {
  return vimKey.getState(state)?.mode ?? "insert";
}

// Where the block cursor is drawn in normal mode: the cell under it, or an empty line's start.
export function cursorCell(state: EditorState): { from: number; to: number } | null {
  if (modeOf(state) !== "normal" || !(state.selection instanceof TextSelection)) return null;
  const line = lineAt(state.doc, state.selection.head);
  if (!line) return null;
  const i = cursorIndex(line, state.selection.head);
  return { from: cellPos(line, i), to: cellEnd(line, i) };
}

// What needs the page laid out.
export type Layout = {
  // One screen line up or down, keeping to the column `x` (the cursor's own when null).
  vertical(pos: number, dir: 1 | -1, x: number | null): { pos: number; x: number } | null;
  // Half a screen up or down: scrolls, and returns where the cursor lands.
  page(pos: number, dir: 1 | -1, x: number | null): number | null;
  // Scrolls the cursor's line to the middle, top or bottom of the screen.
  reveal(pos: number, where: "center" | "top" | "bottom"): void;
};

export type VimHost = {
  state(): EditorState;
  dispatch(tr: Transaction): void;
  undo(): void;
  redo(): void;
  // Nests or lifts the list items in the selection.
  indent(dir: 1 | -1): void;
  run(command: "find" | "find-next" | "find-previous" | "close"): void;
  layout: Layout | null;
  mac: boolean;
  // What the person's vimrc asks for; read on every key, so a change needs no reload.
  config(): VimConfig;
  now(): number;
  clipboard: { write(text: string): void } | null;
};

// What every editor shares, as in Vim: yank in one page, put in another.
export type Shared = {
  register: Register | null;
  lastFind: CharFind | null;
  lastChange: { keys: KeyPress[]; insert: Slice | null } | null;
  // The system clipboard's text as last written or read, to tell when something else changed it.
  clipboard: string | null;
};

export const createShared = (): Shared => ({
  register: null,
  lastFind: null,
  lastChange: null,
  clipboard: null,
});

// What was copied outside Vim becomes the register, as with Vim's `clipboard=unnamed`.
export function adoptClipboard(shared: Shared, text: string) {
  if (text === "" || text === shared.clipboard) return;
  shared.clipboard = text;
  const linewise = text.endsWith("\n");
  shared.register = { text: linewise ? text.slice(0, -1) : text, slice: null, linewise };
}

type Operator = "d" | "c" | "y" | ">" | "<";

type Range = { from: number; to: number; linewise: boolean };

// A key that waits for the next one.
type Wait =
  | { kind: "find"; find: CharFind["kind"] }
  | { kind: "replace" }
  | { kind: "object"; around: boolean }
  | { kind: "g" }
  | { kind: "z" }
  // The `:` line being typed, without the colon.
  | { kind: "command"; text: string };

const waitKeys = (wait: Wait | null): string => {
  if (!wait) return "";
  switch (wait.kind) {
    case "find":
      return wait.find;
    case "replace":
      return "r";
    case "object":
      return wait.around ? "a" : "i";
    case "command":
      return `:${wait.text}`;
    default:
      return wait.kind;
  }
};

const waitFor = (key: string): Wait | null => {
  if (key === "g" || key === "z") return { kind: key };
  if (key === "f" || key === "F" || key === "t" || key === "T") return { kind: "find", find: key };
  if (key === "i" || key === "a") return { kind: "object", around: key === "a" };
  return null;
};

const MOTIONS = new Set(["Backspace", "Enter", "gg"].concat("hl 0^$wWbBeE%jk+-G{}".split("")));
const OPERATORS = "dcy<>";

export class Vim {
  private count = "";
  private op: { key: Operator; count: number | null } | null = null;
  private wait: Wait | null = null;
  private keys: KeyPress[] = [];
  // The column vertical moves keep to: a screen x with layout, a cell index without.
  private goal: number | null = null;
  private keepGoal = false;
  private replaying = false;
  private awaitInsert = false;
  // Commands on a visual selection are not what `.` repeats.
  private inVisual = false;
  private message = "";
  // The keys so far of a mapping that needs more, and when the last one came.
  private held: KeyPress[] = [];
  private heldAt = 0;
  private depth = 0;
  // `VimState.moves` when the last key was done.
  private moves = 0;

  constructor(
    private host: VimHost,
    private shared: Shared,
  ) {}

  mode(): Mode {
    return modeOf(this.host.state());
  }

  // True when the key was Vim's: the editor must not act on it as well.
  key(press: KeyPress): boolean {
    this.catchUp();
    try {
      return this.take(press);
    } finally {
      this.seen();
    }
  }

  // The cursor moved without Vim since the last key: what was half typed, and the column j and
  // k kept to, are from before.
  private catchUp() {
    if ((vimKey.getState(this.host.state())?.moves ?? 0) === this.moves) return;
    this.held = [];
    this.reset();
  }

  private seen() {
    this.moves = vimKey.getState(this.host.state())?.moves ?? 0;
  }

  private take(press: KeyPress): boolean {
    const config = this.host.config();
    const now = this.host.now();
    if (now - this.heldAt > config.timeoutlen) this.settle();
    this.heldAt = now;
    const mode = this.mapMode();
    const maps = mode ? config.maps[mode] : [];
    if (maps.length === 0 && this.held.length === 0) return this.raw(press);
    const keys = this.held.concat(press);
    if (maps.some((map) => map.lhs.length > keys.length && startsWithKeys(map.lhs, keys))) {
      this.held = keys;
      // Insert mode types the keys while it waits; a mapping that completes takes them back.
      if (mode === "i") return false;
      this.showPending();
      return true;
    }
    const exact = maps.find((map) => sameKeys(map.lhs, keys));
    if (exact) {
      const typed = this.held;
      this.held = [];
      if (mode === "i" && !this.untype(typed)) return this.raw(press);
      this.run(exact);
      this.showPending();
      return true;
    }
    if (this.held.length === 0) return this.raw(press);
    this.settle();
    return this.take(press);
  }

  // The held keys turned out not to start a longer mapping: they are a shorter one, or themselves.
  private settle() {
    const held = this.held;
    if (held.length === 0) return;
    this.held = [];
    const mode = this.mapMode();
    const exact = mode && this.host.config().maps[mode].find((map) => sameKeys(map.lhs, held));
    if (mode === "i") {
      if (exact && this.untype(held)) this.run(exact);
      return;
    }
    if (exact) return this.run(exact);
    this.raw(held[0]!);
    for (const press of held.slice(1)) this.take(press);
  }

  private mapMode(): MapMode | null {
    const mode = this.mode();
    if (mode === "insert") return "i";
    // A key that waits for a character (f, r, the : line) takes it as typed.
    if (this.wait) return null;
    if (mode !== "normal") return "v";
    return this.op ? "o" : "n";
  }

  private untype(keys: KeyPress[]): boolean {
    if (keys.length === 0) return true;
    const typed = keys.map((press) => press.key).join("");
    const state = this.host.state();
    const { $head, empty } = state.selection;
    const offset = $head.parentOffset - typed.length;
    if (!empty || offset < 0) return false;
    if ($head.parent.textBetween(offset, $head.parentOffset) !== typed) return false;
    this.host.dispatch(state.tr.delete($head.pos - typed.length, $head.pos));
    return true;
  }

  private run(map: Mapping) {
    // A mapping that maps to itself would never end.
    if (this.depth >= 20) return;
    this.depth++;
    try {
      for (const press of map.rhs) {
        if (map.remap) this.take(press);
        else this.feed(press);
      }
    } finally {
      this.depth--;
    }
  }

  // A key from a mapping, which the editor never sees: insert mode's text is typed here.
  private feed(press: KeyPress) {
    if (press.key === "Escape") return void this.leave();
    if (this.raw(press) || press.ctrl || !isChar(press.key)) return;
    const state = this.host.state();
    if (modeOf(state) === "insert") this.host.dispatch(state.tr.insertText(press.key));
  }

  private raw(press: KeyPress): boolean {
    const mode = this.mode();
    const escape =
      press.key === "Escape" ||
      (press.ctrl === true && (press.key === "[" || (this.host.mac && press.key === "c")));
    if (mode === "insert") return escape && press.key !== "Escape" ? this.leave() : false;
    this.message = "";
    if (escape) return this.leave();
    if (this.wait?.kind === "command") {
      this.commandKey(this.wait, press);
      this.showPending();
      return true;
    }
    if (press.ctrl && !(press.key === "r" || (this.host.mac && "du".includes(press.key)))) {
      return false;
    }
    if (press.key === "Tab") return !this.tabIsEditors();
    this.keys.push(press);
    this.inVisual = mode !== "normal";
    const key = press.ctrl ? `<C-${press.key}>` : press.key;
    if (mode === "normal") this.normal(key);
    else this.visual(key, mode);
    this.showPending();
    return true;
  }

  // Escape. Insert mode ends; a half-typed command or a selection is dropped. False when there
  // was nothing to leave.
  escape(): boolean {
    this.catchUp();
    try {
      return this.leave();
    } finally {
      this.seen();
    }
  }

  private leave(): boolean {
    const mode = this.mode();
    if (mode === "insert") return this.leaveInsert();
    const pending =
      this.count !== "" || this.op !== null || this.wait !== null || this.held.length > 0;
    this.held = [];
    this.reset();
    if (mode === "normal") {
      this.showPending();
      return pending;
    }
    const state = this.host.state();
    const { head } = this.visualEnds(state, mode);
    this.host.dispatch(this.normalAt(state.tr, head));
    return true;
  }

  private commandKey(wait: Wait & { kind: "command" }, press: KeyPress) {
    if (press.key === "Enter") {
      this.done();
      return this.ex(wait.text.trim());
    }
    if (press.key === "Backspace") {
      if (wait.text === "") return this.done();
      wait.text = wait.text.slice(0, -1);
      return;
    }
    if (!press.ctrl && isChar(press.key)) wait.text += press.key;
  }

  private ex(command: string) {
    const { doc } = this.host.state();
    const name = command.replace(/!$/, "");
    if (name === "") return;
    if (/^\d+$/.test(name) || name === "$") {
      const first = firstLine(doc);
      const line =
        name === "$"
          ? lastLine(doc)
          : first && (lineSteps(doc, first, 1, Math.min(Number(name), 99999) - 1) ?? first);
      if (line) this.move(firstNonBlank(line));
      return;
    }
    const writes = /^(w|write|up|update|wa|wall)$/.test(name);
    const quits = /^(q|quit|clo|close|bd|bdelete)$/.test(name);
    if (writes) this.message = "Pages save as you type";
    else if (quits || /^(wq|x|xit)$/.test(name)) this.host.run("close");
    else if (!/^(noh|nohlsearch)$/.test(name)) this.message = `Not a command: ${command}`;
  }

  private store(register: Register) {
    this.shared.register = register;
    if (!this.host.config().clipboard) return;
    const text = register.linewise ? `${register.text}\n` : register.text;
    this.shared.clipboard = text;
    this.host.clipboard?.write(text);
  }

  private reset() {
    this.count = "";
    this.op = null;
    this.wait = null;
    this.keys = [];
    if (!this.keepGoal) this.goal = null;
    this.keepGoal = false;
  }

  // A command ended. `change`: it is what `.` repeats.
  private done(change = false) {
    if (change && !this.replaying && !this.inVisual) {
      this.shared.lastChange = { keys: this.keys, insert: null };
      this.awaitInsert = vimKey.getState(this.host.state())?.mode === "insert";
    }
    this.reset();
  }

  private showPending() {
    const state = this.host.state();
    const pending = `${this.op ? `${this.op.count ?? ""}${this.op.key}` : ""}${this.count}${waitKeys(this.wait)}${this.held.map((press) => press.key).join("")}`;
    const shown = vimKey.getState(state);
    if (shown?.pending === pending && shown.message === this.message) return;
    this.host.dispatch(state.tr.setMeta(vimKey, { pending, message: this.message }));
  }

  private takeCount(): number | null {
    const own = this.count === "" ? null : Number(this.count);
    const ops = this.op?.count ?? null;
    this.count = "";
    if (own === null && ops === null) return null;
    return Math.min((own ?? 1) * (ops ?? 1), 9999);
  }

  private cursor(state: EditorState): number | null {
    if (!selectsText(state)) return null;
    return lineAt(state.doc, state.selection.head) ? snap(state.doc, state.selection.head) : null;
  }

  private tabIsEditors(): boolean {
    const { $from } = this.host.state().selection;
    for (let depth = $from.depth; depth > 0; depth--) {
      if (/Item$|^table/.test($from.node(depth).type.name)) return true;
    }
    return false;
  }

  private normalAt(tr: Transaction, pos: number): Transaction {
    const at = Math.max(0, Math.min(pos, tr.doc.content.size));
    const $at = tr.doc.resolve(at);
    const selection = $at.parent.inlineContent
      ? TextSelection.create(tr.doc, snap(tr.doc, at))
      : TextSelection.near($at, 1);
    return tr
      .setSelection(selection)
      .setMeta(vimKey, { mode: "normal", lines: null, insertStart: null })
      .scrollIntoView();
  }

  private insertAt(tr: Transaction, pos: number): Transaction {
    return tr
      .setSelection(TextSelection.create(tr.doc, pos))
      .setMeta(vimKey, { mode: "insert", lines: null, insertStart: pos })
      .scrollIntoView();
  }

  // A change to the document: its own undo step.
  private change(tr: Transaction) {
    this.host.dispatch(startUndoStep(this.host.state(), tr));
  }

  private move(pos: number) {
    const state = this.host.state();
    this.host.dispatch(this.normalAt(state.tr, pos));
  }

  private leaveInsert(): boolean {
    const state = this.host.state();
    const { head } = state.selection;
    if (this.awaitInsert && this.shared.lastChange && !this.replaying) {
      const start = vimKey.getState(state)?.insertStart ?? null;
      this.shared.lastChange.insert =
        start !== null && head > start ? state.doc.slice(start, head) : null;
    }
    this.awaitInsert = false;
    const line = lineAt(state.doc, head);
    const pos = line ? cellPos(line, Math.max(0, cellIndex(line, head) - 1)) : head;
    this.host.dispatch(this.normalAt(state.tr, pos));
    return true;
  }

  // A motion's target, null when it cannot move, undefined when the key is no motion.
  private target(key: string, pos: number, op: boolean): Target | null | undefined {
    const state = this.host.state();
    if (key !== ";" && key !== "," && !MOTIONS.has(key)) return undefined;
    const count = this.takeCount();
    if (key === ";" || key === ",") {
      const last = this.shared.lastFind;
      if (!last) return null;
      const flip = { f: "F", F: "f", t: "T", T: "t" } as const;
      const find = key === ";" ? last : { ...last, kind: flip[last.kind] };
      return findChar({ doc: state.doc, pos, count, op }, find, true);
    }
    if (!op && (key === "j" || key === "k")) return this.vertical(key === "j" ? 1 : -1, count, pos);
    return motion(key, { doc: state.doc, pos, count, op });
  }

  // `j` and `k` on their own go by screen lines, as `gj` and `gk` do: paragraphs wrap.
  private vertical(dir: 1 | -1, count: number | null, from: number): Target | null {
    const { doc } = this.host.state();
    const layout = this.host.layout;
    this.keepGoal = true;
    if (layout) {
      let pos = from;
      let x = this.goal;
      for (let n = 0; n < (count ?? 1); n++) {
        const next = layout.vertical(pos, dir, x);
        if (!next) break;
        pos = next.pos;
        x = next.x;
      }
      this.goal = x;
      return pos === from ? null : { pos, linewise: true };
    }
    const line = lineAt(doc, from);
    if (!line) return null;
    const column = this.goal ?? cursorIndex(line, from);
    this.goal = column;
    const to = lineSteps(doc, line, dir, count ?? 1);
    return to && { pos: cellPos(to, Math.min(column, Math.max(0, to.cells.length - 1))) };
  }

  private rangeTo(doc: ProseMirrorNode, from: number, target: Target): Range {
    if (target.linewise) return { from, to: target.pos, linewise: true };
    const start = Math.min(from, target.pos);
    const end = Math.max(from, target.pos);
    return { from: start, to: target.inclusive ? endOfCell(doc, end) : end, linewise: false };
  }

  private normal(key: string) {
    const state = this.host.state();
    const { doc } = state;
    const cursor = this.cursor(state);
    if (cursor === null) return this.onObject(key);
    const line = lineAt(doc, cursor)!;
    const i = cursorIndex(line, cursor);

    const wait = this.wait;
    if (wait) {
      this.wait = null;
      if (wait.kind === "replace") {
        const count = this.takeCount() ?? 1;
        const cells = line.cells.slice(i, i + count);
        const fits = isChar(key) && cells.length === count;
        if (!fits || cells.some((cell) => cell.ch === OBJECT)) return this.done();
        const tr = state.tr;
        for (const cell of cells.toReversed()) tr.insertText(key, cell.pos, cell.pos + cell.size);
        this.change(this.normalAt(tr, tr.mapping.map(cells[cells.length - 1]!.pos, -1)));
        return this.done(true);
      }
      if (wait.kind === "object") {
        const span = textObject(doc, cursor, wait.around, key);
        const op = this.op;
        if (!span || !op) return this.done();
        return this.operate(op.key, { ...span, linewise: false }, cursor);
      }
      return this.go(this.waited(wait, key, cursor, this.op !== null), cursor);
    }

    if (/^[1-9]$/.test(key) || (key === "0" && this.count !== "")) {
      this.count += key;
      return;
    }
    if (key === ":" && !this.op) {
      this.wait = { kind: "command", text: "" };
      return;
    }
    const starts = waitFor(key);
    // `i` and `a` wait for a text object only after an operator.
    if (starts && (starts.kind !== "object" || this.op)) {
      this.wait = starts;
      return;
    }
    if (OPERATORS.includes(key)) {
      if (!this.op) {
        this.op = { key: key as Operator, count: this.takeCount() };
        return;
      }
      if (this.op.key !== key) return this.done();
      // `dd`, `3yy`: this line and the ones after it.
      const last = lineSteps(doc, line, 1, (this.takeCount() ?? 1) - 1) ?? line;
      return this.operate(this.op.key, { from: cursor, to: last.from, linewise: true }, cursor);
    }
    if (this.op?.key === "c" && (key === "w" || key === "W") && this.count === "") {
      // `cw` on a word changes to its end, not up to the next word.
      const cell = line.cells[i];
      if (cell && !isSpace(cell.ch) && this.op.count === null) {
        const span = textObject(doc, cursor, false, key);
        if (span) return this.operate("c", { from: cursor, to: span.to, linewise: false }, cursor);
      }
    }
    const target = this.target(key, cursor, this.op !== null);
    if (target !== undefined) return this.go(target, cursor);
    if (this.op) return this.done();

    const count = this.takeCount();
    switch (key) {
      case "i":
        this.host.dispatch(this.insertAt(state.tr, cursor));
        return this.done(true);
      case "a":
        this.host.dispatch(this.insertAt(state.tr, cellEnd(line, i)));
        return this.done(true);
      case "I":
        this.host.dispatch(this.insertAt(state.tr, firstNonBlank(line)));
        return this.done(true);
      case "A":
        this.host.dispatch(this.insertAt(state.tr, line.to));
        return this.done(true);
      case "o":
      case "O":
        this.openLine(line, key === "o");
        return this.done(true);
      case "x":
      case "Delete":
      case "s": {
        const to = cellEnd(line, Math.min(i + (count ?? 1), line.cells.length) - 1);
        if (to <= cursor && key !== "s") return this.done();
        const range = { from: cursor, to: Math.max(to, cursor), linewise: false };
        return this.operate(key === "s" ? "c" : "d", range, cursor);
      }
      case "X": {
        const from = cellPos(line, Math.max(0, i - (count ?? 1)));
        if (from >= cursor) return this.done();
        return this.operate("d", { from, to: cursor, linewise: false }, cursor);
      }
      case "D":
      case "C":
        return this.operate(
          key === "D" ? "d" : "c",
          { from: cursor, to: line.to, linewise: false },
          cursor,
        );
      case "S":
        return this.operate("c", { from: cursor, to: cursor, linewise: true }, cursor);
      case "Y": {
        const last = lineSteps(doc, line, 1, (count ?? 1) - 1) ?? line;
        return this.operate("y", { from: cursor, to: last.from, linewise: true }, cursor);
      }
      case "p":
      case "P": {
        const register = this.shared.register;
        if (!register) return this.done();
        const tr = state.tr;
        if (register.linewise) {
          const at = putLines(tr, register, cursor, key === "P");
          if (at === null) return this.done();
          this.change(this.normalAt(tr, this.lineStart(tr.doc, at)));
        } else {
          const at = putChars(tr, register, key === "P" ? cursor : cellEnd(line, i));
          this.change(this.normalAt(tr, at));
        }
        return this.done(true);
      }
      case "J":
        return this.join(line, cursor);
      case "r":
        this.wait = { kind: "replace" };
        this.count = count === null ? "" : String(count);
        return;
      case "~": {
        const cells = line.cells.slice(i, i + (count ?? 1));
        if (cells.length === 0) return this.done();
        const tr = state.tr;
        this.swapCase(tr, cells[0]!.pos, cellEnd(line, i + cells.length - 1), "~");
        this.change(this.normalAt(tr, cellPos(lineAt(tr.doc, cursor)!, i + cells.length)));
        return this.done(true);
      }
      case "u":
        for (let n = 0; n < (count ?? 1); n++) this.host.undo();
        return this.done();
      case "<C-r>":
        for (let n = 0; n < (count ?? 1); n++) this.host.redo();
        return this.done();
      case ".":
        return this.repeat();
      case "v":
        this.select(state.tr, cursor, cursor, false);
        return this.done();
      case "V":
        this.select(state.tr, cursor, cursor, true);
        return this.done();
      case "/":
        this.host.run("find");
        return this.done();
      case "n":
      case "N":
        this.host.run(key === "n" ? "find-next" : "find-previous");
        return this.done();
      case "<C-d>":
      case "<C-u>":
        return this.page(key === "<C-d>" ? 1 : -1, cursor);
      default:
        return this.done();
    }
  }

  // Where the key a find, `g` or `z` waited for goes; null for nowhere.
  private waited(wait: Wait, key: string, pos: number, op: boolean): Target | null {
    const { doc } = this.host.state();
    switch (wait.kind) {
      case "find": {
        if (!isChar(key)) return null;
        const find = { kind: wait.find, ch: key };
        this.shared.lastFind = find;
        return findChar({ doc, pos, count: this.takeCount(), op }, find);
      }
      case "g":
        if (key === "g") return this.target("gg", pos, op) ?? null;
        return key === "j" || key === "k" ? (this.target(key, pos, false) ?? null) : null;
      case "z": {
        const where = ({ z: "center", t: "top", b: "bottom" } as const)[key];
        if (where) this.host.layout?.reveal(pos, where);
        return null;
      }
      default:
        return null;
    }
  }

  // Moves to a motion's target, or hands it to the waiting operator.
  private go(target: Target | null, cursor: number) {
    const op = this.op;
    if (!target) return this.done();
    if (!op) {
      this.move(target.pos);
      return this.done();
    }
    return this.operate(op.key, this.rangeTo(this.host.state().doc, cursor, target), cursor);
  }

  private page(dir: 1 | -1, cursor: number) {
    const { doc } = this.host.state();
    this.keepGoal = true;
    const layout = this.host.layout;
    const pos = layout
      ? layout.page(cursor, dir, this.goal)
      : (lineSteps(doc, lineAt(doc, cursor)!, dir, 10)?.from ?? null);
    if (pos !== null) this.move(pos);
    return this.done();
  }

  private lineStart(doc: ProseMirrorNode, pos: number): number {
    const line = lineAt(doc, pos);
    return line ? firstNonBlank(line) : pos;
  }

  private operate(op: Operator, range: Range, cursor: number) {
    const state = this.host.state();
    const { doc } = state;
    if (op === ">" || op === "<") {
      const first = lineAt(doc, Math.min(range.from, range.to));
      const last = lineAt(doc, Math.max(range.from, range.to));
      if (!first || !last) return this.done();
      this.host.dispatch(state.tr.setSelection(TextSelection.create(doc, first.from, last.to)));
      this.host.indent(op === ">" ? 1 : -1);
      const after = this.host.state();
      this.host.dispatch(this.normalAt(after.tr, this.lineStart(after.doc, after.selection.from)));
      return this.done(true);
    }
    const tr = state.tr;
    if (range.linewise) {
      const lines = lineRange(doc, range.from, range.to);
      if (!lines) return this.done();
      this.store(yankLines(doc, lines));
      if (op === "y") {
        // The cursor stays, or goes up to the first line taken.
        const top = Math.min(range.from, range.to);
        if (top < cursor) this.move(this.lineStart(doc, top));
        return this.done();
      }
      if (op === "d") {
        const at = deleteLines(tr, lines);
        this.change(this.normalAt(tr, this.lineStart(tr.doc, at)));
      } else this.change(this.insertAt(tr, clearLines(tr, lines)));
      return this.done(true);
    }
    const from = Math.min(range.from, range.to);
    const to = Math.max(range.from, range.to);
    if (from === to && op !== "c") return this.done();
    if (from < to) this.store(yankChars(doc, from, to));
    if (op === "y") {
      this.move(from);
      return this.done();
    }
    if (from < to) tr.delete(from, to);
    if (op === "d") this.change(this.normalAt(tr, from));
    else this.change(this.insertAt(tr, from));
    return this.done(true);
  }

  // `o` and `O`: a new line under or over this one, and insert mode on it.
  private openLine(line: Line, below: boolean) {
    const state = this.host.state();
    const { block } = line;
    const tr = state.tr;
    if (block.node.type.spec.code) {
      // Stays in the code block, at this line's indentation.
      const indent = /^[ \t]*/.exec(lineText(line))![0];
      if (below) tr.insertText(`\n${indent}`, line.to);
      else tr.insertText(`${indent}\n`, line.from);
      const at = below ? line.to + 1 + indent.length : line.from + indent.length;
      return this.change(this.insertAt(tr, at));
    }
    const at = below ? block.end : block.start;
    const $at = state.doc.resolve(at);
    const parent = $at.node(-1);
    const fallback = parent.contentMatchAt($at.indexAfter(-1)).defaultType;
    const plain = fallback?.isTextblock && !fallback.spec.code ? fallback : block.node.type;
    // In a list, the new line is a new item.
    const item = parent.type.name.endsWith("Item") && parent.firstChild === block.node;
    const inner = below ? { type: plain } : { type: block.node.type, attrs: block.node.attrs };
    try {
      if (item) tr.split(at, 2, [{ type: parent.type }, inner]);
      else tr.split(at, 1, [inner]);
    } catch {
      return;
    }
    // Over a heading, the new line is plain text; the heading stays what it is.
    if (!below && !item && plain !== block.node.type) tr.setNodeMarkup(block.pos, plain);
    this.change(this.insertAt(tr, below ? at + (item ? 4 : 2) : at));
  }

  // `J`: the next line comes up onto this one, a space between them.
  private join(line: Line, cursor: number) {
    const state = this.host.state();
    const { doc } = state;
    const tr = state.tr;
    const next = line.block.lines[line.index + 1];
    if (next) {
      const start = firstNonBlank(next);
      const gap = next.cells.length === 0 || line.cells.length === 0 ? "" : " ";
      tr.insertText(gap, line.to, next.cells.length === 0 ? next.from : start);
      this.change(this.normalAt(tr, line.to));
      return this.done(true);
    }
    const other = adjacentLine(doc, line, 1);
    if (!other) return this.done();
    const lines = lineRange(doc, other.from, other.from);
    if (!lines || lines.kind !== "blocks" || !lines.removable) return this.done();
    const code = Boolean(line.block.node.type.spec.code);
    const content = other.block.node.content;
    const gap = content.size === 0 || line.block.node.content.size === 0 ? "" : " ";
    try {
      tr.delete(lines.from, lines.to);
      if (code) tr.insertText(gap + other.block.node.textContent, line.block.end);
      else {
        tr.insert(line.block.end, content);
        if (gap) tr.insertText(gap, line.block.end);
      }
    } catch {
      return this.done();
    }
    this.change(this.normalAt(tr, gap ? line.block.end : cursor));
    return this.done(true);
  }

  private swapCase(tr: Transaction, from: number, to: number, how: "~" | "u" | "U") {
    const pieces: { from: number; to: number; text: string }[] = [];
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText) return true;
      const start = Math.max(from, pos);
      const end = Math.min(to, pos + node.nodeSize);
      const text = node.text!.slice(start - pos, end - pos);
      const swapped =
        how === "u"
          ? text.toLowerCase()
          : how === "U"
            ? text.toUpperCase()
            : Array.from(text, (ch) =>
                ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase(),
              ).join("");
      if (swapped !== text) pieces.push({ from: start, to: end, text: swapped });
      return false;
    });
    for (const piece of pieces.toReversed()) tr.insertText(piece.text, piece.from, piece.to);
  }

  // `.`: the last change again, with what was typed in it.
  private repeat() {
    const last = this.shared.lastChange;
    if (!last || this.replaying) return this.done();
    this.replaying = true;
    try {
      this.reset();
      for (const press of last.keys) this.raw(press);
      const state = this.host.state();
      if (vimKey.getState(state)?.mode === "insert") {
        if (last.insert) this.host.dispatch(state.tr.replaceSelection(last.insert));
        this.leaveInsert();
      }
    } finally {
      this.replaying = false;
    }
    return this.done();
  }

  // Normal mode with no text cursor: an image, an embed or a table's cells are selected.
  private onObject(key: string) {
    const state = this.host.state();
    const { selection, doc } = state;
    const near = (dir: 1 | -1) =>
      TextSelection.findFrom(doc.resolve(dir > 0 ? selection.to : selection.from), dir, true);
    const paragraph = doc.type.schema.nodes.paragraph;
    switch (key) {
      case "j":
      case "l":
      case "w":
      case "}":
      case "Enter": {
        const found = near(1);
        if (found) this.move(found.head);
        break;
      }
      case "k":
      case "h":
      case "b":
      case "{": {
        const found = near(-1);
        if (found) this.move(found.head);
        break;
      }
      case "y":
      case "d":
      case "x":
        if (selection.empty) break;
        this.store({
          text: doc.textBetween(selection.from, selection.to, "\n"),
          slice: selection.content(),
          linewise: selection instanceof NodeSelection && selection.node.isBlock,
        });
        if (key !== "y") this.change(state.tr.deleteSelection().scrollIntoView());
        break;
      case "o":
      case "O": {
        // A line to type on beside it: the way out of an embed at the document's end.
        const at = key === "o" ? selection.to : selection.from;
        const $at = doc.resolve(at);
        if (!paragraph || !$at.parent.canReplaceWith($at.index(), $at.index(), paragraph)) break;
        this.change(this.insertAt(state.tr.insert(at, paragraph.create()), at + 1));
        break;
      }
      case "u":
        this.host.undo();
        break;
      case "<C-r>":
        this.host.redo();
        break;
    }
    return this.done();
  }

  // The cells the selection's two ends are on.
  private visualEnds(state: EditorState, mode: Mode): { anchor: number; head: number } {
    const lines = vimKey.getState(state)?.lines;
    if (mode === "visual-line" && lines) return lines;
    const { anchor, head, empty } = state.selection;
    if (empty) return { anchor: snap(state.doc, head), head: snap(state.doc, head) };
    return head > anchor
      ? { anchor, head: cellBefore(state.doc, head) }
      : { anchor: cellBefore(state.doc, anchor), head };
  }

  private select(tr: Transaction, anchor: number, head: number, linewise: boolean) {
    const { doc } = tr;
    const forward = head >= anchor;
    let from = Math.min(anchor, head);
    let to = endOfCell(doc, Math.max(anchor, head));
    if (linewise) {
      from = lineAt(doc, from)?.from ?? from;
      to = lineAt(doc, to)?.to ?? to;
    }
    this.host.dispatch(
      tr
        .setSelection(TextSelection.create(doc, forward ? from : to, forward ? to : from))
        .setMeta(vimKey, {
          mode: linewise ? "visual-line" : "visual",
          lines: linewise ? { anchor, head } : null,
        })
        .scrollIntoView(),
    );
  }

  private visual(key: string, mode: Mode) {
    const state = this.host.state();
    const { doc } = state;
    const linewise = mode === "visual-line";
    const { anchor, head } = this.visualEnds(state, mode);
    const extend = (target: Target | null) => {
      if (target) this.select(this.host.state().tr, anchor, target.pos, linewise);
      return this.done();
    };

    const wait = this.wait;
    if (wait) {
      this.wait = null;
      if (wait.kind === "object") {
        const span = textObject(doc, head, wait.around, key);
        if (span && span.to > span.from) {
          this.select(state.tr, span.from, cellBefore(doc, span.to), false);
        }
        return this.done();
      }
      return extend(this.waited(wait, key, head, false));
    }
    if (/^[1-9]$/.test(key) || (key === "0" && this.count !== "")) {
      this.count += key;
      return;
    }
    const starts = waitFor(key);
    if (starts) {
      this.wait = starts;
      return;
    }
    // Whole lines are picked a line at a time, not a screen line at a time.
    const target =
      linewise && (key === "j" || key === "k")
        ? motion(key, { doc, pos: head, count: this.takeCount(), op: true })
        : this.target(key, head, false);
    if (target !== undefined) return extend(target);

    const from = Math.min(anchor, head);
    const range: Range = linewise
      ? { from, to: Math.max(anchor, head), linewise: true }
      : { from: state.selection.from, to: state.selection.to, linewise: false };
    switch (key) {
      case "v":
      case "V": {
        const same = (key === "V") === linewise;
        if (same) this.host.dispatch(this.normalAt(state.tr, head));
        else this.select(state.tr, anchor, head, key === "V");
        return this.done();
      }
      case "o":
        this.select(state.tr, head, anchor, linewise);
        return this.done();
      case "d":
      case "x":
      case "Delete":
      case "Backspace":
        return this.visualOperate("d", range);
      case "X":
      case "D":
        return this.visualOperate("d", { ...range, linewise: true });
      case "c":
      case "s":
        return this.visualOperate("c", range);
      case "S":
      case "C":
        return this.visualOperate("c", { ...range, linewise: true });
      case "y":
        return this.visualOperate("y", range);
      case "Y":
        return this.visualOperate("y", { ...range, linewise: true });
      case ">":
      case "<":
        return this.visualOperate(key, range);
      case "~":
      case "u":
      case "U": {
        const tr = state.tr;
        this.swapCase(tr, state.selection.from, state.selection.to, key);
        this.change(this.normalAt(tr, from));
        return this.done();
      }
      case "J": {
        this.host.dispatch(this.normalAt(state.tr, from));
        const first = lineAt(doc, from);
        const last = lineAt(doc, Math.max(anchor, head));
        let joins = 0;
        for (let line = first; line && last && line.from < last.from; joins++) {
          line = lineSteps(doc, line, 1, 1);
        }
        for (let n = 0; n < Math.max(1, joins); n++) {
          const now = this.host.state();
          const cursor = this.cursor(now);
          const line = cursor === null ? null : lineAt(now.doc, cursor);
          if (!line || cursor === null) break;
          this.join(line, cursor);
        }
        return this.done();
      }
      case "p":
      case "P": {
        const register = this.shared.register;
        if (!register) return this.done();
        const tr = state.tr;
        let at: number | null;
        // What is replaced goes to the register, as in Vim.
        if (range.linewise) {
          const lines = lineRange(doc, range.from, range.to);
          if (!lines) return this.done();
          this.store(yankLines(doc, lines));
          if (register.linewise) {
            // Put under the selection first: what is over it keeps its positions.
            at = putLines(tr, register, range.to, false);
            const steps = tr.steps.length;
            deleteLines(tr, lines);
            if (at !== null) at = this.lineStart(tr.doc, tr.mapping.slice(steps).map(at));
          } else {
            at = putChars(tr, register, clearLines(tr, lines));
          }
        } else {
          if (range.to > range.from) {
            this.store(yankChars(doc, range.from, range.to));
            tr.delete(range.from, range.to);
          }
          at = register.linewise
            ? putLines(tr, register, range.from, false)
            : putChars(tr, register, range.from);
          if (register.linewise && at !== null) at = this.lineStart(tr.doc, at);
        }
        if (at !== null) this.change(this.normalAt(tr, at));
        return this.done();
      }
      case "/":
        this.host.run("find");
        return this.done();
      case "n":
      case "N":
        this.host.run(key === "n" ? "find-next" : "find-previous");
        return this.done();
      case "<C-d>":
      case "<C-u>": {
        const layout = this.host.layout;
        this.keepGoal = true;
        const pos = layout?.page(head, key === "<C-d>" ? 1 : -1, this.goal) ?? null;
        return extend(pos === null || !lineAt(doc, pos) ? null : { pos: snap(doc, pos) });
      }
      default:
        return this.done();
    }
  }

  private visualOperate(op: Operator, range: Range) {
    const cursor = Math.min(range.from, range.to);
    // The operator works from normal mode, on the range the selection covered.
    this.host.dispatch(this.normalAt(this.host.state().tr, cursor));
    if (!range.linewise && range.from === range.to && op !== "c") return this.done();
    this.operate(op, range, cursor);
  }
}
