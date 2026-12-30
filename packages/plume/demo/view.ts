import { editNatively, LINE_BREAK, OBJECT } from "../src/index";
import type {
  Block,
  Container,
  Decoration,
  DecorationInput,
  Intent,
  MarkValue,
  Point,
  SelectionRange,
  Session,
  Update,
  ViewNode,
} from "../src/index";
import { marksAt } from "../src/patch";

type Loose<T> = T extends unknown ? Omit<T, "rev" | "seq"> : never;

export type Exchange = { intent: Loose<Intent> | null; update: Update; ms: number };

// Grid tables are placed on the editor's own CSS grid, so every block stays a child of the
// editor and offsets in it stay what the browser's selection gives.
const GRID = 60;

// An adapter for the browser that behaves like the native ones will: the browser's text
// input changes text inside a block by itself, everything else is refused and sent to the
// engine, and what the engine answers is applied block by block. No prosemirror-view.
export class DomView {
  blocks: Block[] = [];
  selection: SelectionRange | null = null;
  private elements = new Map<string, HTMLElement>();
  private rev = 0;
  private composing = false;
  private composed: Update["composing"] = null;
  // The block the browser is composing in.
  private composingIn: string | null = null;
  // The composed text is selected for the browser to go on over it: no selection of the person's.
  private resuming = false;
  private applying = false;
  // The engine ended the composition: what the browser still says of it is not passed on.
  private dropped = false;
  // Blocks whose patch waited for a composition to end.
  private deferred = new Set<string>();
  // Where the browser just deleted text itself, and the marks text typed there gets.
  private replaced: { from: Point; to: Point } | null = null;
  private carried: { at: Point; marks: readonly MarkValue[] } | null = null;
  // A press of the mouse: the browser's next selection is the person's, even over whole blocks.
  private pointing = false;
  private stop: () => void;

  constructor(
    private root: HTMLElement,
    private session: Session,
    private onExchange: (exchange: Exchange) => void,
  ) {
    const snapshot = session.snapshot();
    this.rev = snapshot.rev;
    this.blocks = [...snapshot.blocks];
    this.selection = snapshot.selection;
    root.replaceChildren(...this.blocks.map((block) => this.create(block)));
    this.stop = session.subscribe((update) => {
      this.apply(update);
      this.onExchange({ intent: null, update, ms: 0 });
    });
    root.addEventListener("beforeinput", this.beforeInput);
    root.addEventListener("input", this.input);
    root.addEventListener("keydown", this.keyDown);
    root.addEventListener("compositionstart", this.compositionStart);
    root.addEventListener("compositionend", this.compositionEnd);
    root.addEventListener("click", this.click);
    root.addEventListener("mousedown", this.mouseDown);
    document.addEventListener("selectionchange", this.selectionChange);
  }

  destroy() {
    this.stop();
    this.root.removeEventListener("beforeinput", this.beforeInput);
    this.root.removeEventListener("input", this.input);
    this.root.removeEventListener("keydown", this.keyDown);
    this.root.removeEventListener("compositionstart", this.compositionStart);
    this.root.removeEventListener("compositionend", this.compositionEnd);
    this.root.removeEventListener("click", this.click);
    this.root.removeEventListener("mousedown", this.mouseDown);
    document.removeEventListener("selectionchange", this.selectionChange);
  }

  // What is on screen, what the view holds and what the engine holds, when they differ.
  mismatch(): string | null {
    const engine = this.session.blocks;
    if (engine.length !== this.blocks.length)
      return `${this.blocks.length} blocks held, ${engine.length} in the engine`;
    for (const [index, block] of this.blocks.entries()) {
      const shown = block.kind === "text" ? readText(this.textOf(block.key)!) : block.text;
      const wanted = engine[index]!;
      if (block.key !== wanted.key || block.text !== wanted.text || shown !== wanted.text) {
        return `block ${index}: shows ${JSON.stringify(shown)}, engine has ${JSON.stringify(wanted.text)}`;
      }
    }
    return null;
  }

  command(name: string, args?: unknown) {
    this.syncSelection();
    this.send({ type: "command", name, args });
    this.root.focus();
  }

  decorate(group: string, decorations: readonly DecorationInput[]) {
    this.session.setDecorations(group, decorations);
  }

  send(intent: Loose<Intent>): Update {
    const carried = this.carried;
    this.carried = null;
    const stays =
      intent.type === "select" &&
      carried !== null &&
      samePoint(intent.anchor, carried.at) &&
      samePoint(intent.head, carried.at);
    if (stays) this.carried = carried;
    const start = performance.now();
    const update = this.session.dispatch({ ...intent, rev: this.rev } as Intent);
    const ms = performance.now() - start;
    // Where the engine changed nothing the view shows, the browser's selection is the truth.
    const own = intent.type === "select" || (intent.type === "edit" && intent.applied);
    const typed = intent.type === "edit" && intent.composing === true;
    this.apply(update, own && !update.patches.length && !update.reset, typed);
    this.onExchange({ intent, update, ms });
    return update;
  }

  private get wholeSelected() {
    return Boolean(this.selection?.blocks || this.selection?.cells);
  }

  private apply(update: Update, keepSelection = false, typed = false) {
    this.rev = update.rev;
    this.composed = update.composing;
    this.selection = update.selection;
    // Someone else moved the composed text into another block: the browser's composition ends with
    // the text it was in, and the next one goes on over the same text there.
    const moved =
      this.composing && update.composing && update.composing.block !== this.composingIn
        ? update.composing
        : null;
    if (moved && this.composingIn) this.composing = false;
    if (this.composingIn && !typed && !update.composing) {
      this.dropped = this.composing;
      this.composing = false;
      this.composingIn = null;
      this.resuming = false;
      // The browser goes on composing wherever the selection is put, until it loses the focus.
      if (this.dropped) {
        this.root.blur();
        this.root.focus();
      }
    }
    if (update.reset) {
      this.blocks = [...update.reset];
      this.elements.clear();
      this.root.replaceChildren(...this.blocks.map((block) => this.create(block)));
    }
    for (const patch of update.patches) {
      if (patch.type === "splice") {
        for (const key of patch.remove) {
          this.blocks.splice(this.index(key), 1);
          this.elements.get(key)?.remove();
          this.elements.delete(key);
        }
        const at = patch.after === null ? 0 : this.index(patch.after) + 1;
        this.blocks.splice(at, 0, ...patch.insert);
        const before = this.root.children[at] ?? null;
        for (const block of patch.insert) this.root.insertBefore(this.create(block), before);
        continue;
      }
      const { block } = patch;
      this.blocks[this.index(block.key)] = block;
      // A composition must not have its text node replaced under it: what someone else changed
      // beside it goes into the text that is there, and the rest waits for its end.
      if (this.composing && !patch.whole && this.patchText(block.key, patch.text, update.composing))
        this.deferred.add(block.key);
      else this.render(block);
    }
    this.tint();
    if (!keepSelection && !this.composing) this.showSelection();
    if (moved && this.composingIn) {
      const from = this.domAt({ block: moved.block, offset: moved.from })!;
      const to = this.domAt({ block: moved.block, offset: moved.to })!;
      document.getSelection()!.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
      this.composingIn = null;
      this.resuming = true;
    }
  }

  // The change made in the block's own text nodes, where one of them holds all of it.
  private patchText(
    key: string,
    change?: { from: number; to: number; insert: string },
    composing?: Update["composing"],
  ): boolean {
    if (!change) return true;
    const { from, to, insert } = change;
    const place = nodeAt(this.textOf(key)!, from);
    const { node, offset } = place;
    if (!(node instanceof Text) || offset + to - from > node.data.length) return false;
    // Text put in right where the browser composes would be in its composition: the letter before
    // goes in again with it.
    const isBefore = composing?.block === key && composing.from === from + insert.length;
    if (from === to && isBefore && offset > 0) {
      node.insertData(offset - 1, node.data[offset - 1]! + insert);
      node.deleteData(offset + insert.length, 1);
    } else node.replaceData(offset, to - from, insert);
    return true;
  }

  private index(key: string): number {
    const index = this.blocks.findIndex((block) => block.key === key);
    if (index < 0) throw new Error(`demo: no block ${key}`);
    return index;
  }

  private create(block: Block): HTMLElement {
    const element = document.createElement("div");
    this.elements.set(block.key, element);
    this.render(block);
    return element;
  }

  private render(block: Block) {
    const element = this.elements.get(block.key);
    if (!element) return;
    element.className = `block ${block.kind} type-${block.type}`;
    element.dataset.key = block.key;
    if (block.type === "heading") element.classList.add(`level-${String(block.attrs.level ?? 1)}`);

    const gutter: HTMLElement[] = [];
    let level = 0;
    let fill: string | null = null;
    const table = block.containers.find((container) => container.style.grid);
    const cell = block.containers.find((container) => container.style.cell);
    block.containers.forEach((container, index) => {
      const { style } = container;
      // Inside a grid cell the cell is the box: what is around the table does not indent it.
      if (table && index >= block.containers.indexOf(table)) return;
      const leads = index >= block.lead;
      if (style.fill) fill = style.fill;
      if (style.bar) {
        gutter.push(make("span", "bar", { style: `left:${level * 26 + 4}px` }));
        level++;
      }
      if (style.indent) level += style.indent;
      if (leads && foldable(container)) {
        gutter.push(
          make("span", "fold-marker", {
            "data-event": "toggle",
            "data-target": container.key,
            "data-label": folded(container) ? "▸" : "▾",
            style: `left:${level * 26 - 18}px`,
          }),
        );
      }
      if (style.title && leads) gutter.push(make("span", "title", { "data-label": style.title }));
      if (style.marker && leads) {
        const marker = make("span", `marker ${style.marker.kind}`, {
          style: `left:${(level - 1) * 26}px`,
        });
        if (style.marker.kind === "bullet") marker.dataset.label = "•";
        if (style.marker.kind === "number") marker.dataset.label = `${style.marker.value}.`;
        if (style.marker.kind === "checkbox") {
          const box = make("input", "", {
            type: "checkbox",
            "data-event": "toggle",
            "data-target": container.key,
          });
          (box as HTMLInputElement).checked = style.marker.checked;
          marker.append(box);
        }
        gutter.push(marker);
      }
    });
    element.style.paddingLeft = `${level * 26}px`;
    element.dataset.fill = fill ?? "";
    element.style.gridColumn = "1 / -1";
    element.style.textAlign = "";
    if (table && cell) {
      const columns = Math.max(1, table.style.grid!.columns);
      const place = cell.style.cell!;
      const start = 1 + Math.round((place.column * GRID) / columns);
      const end = 1 + Math.round(((place.column + place.colspan) * GRID) / columns);
      element.style.gridColumn = `${start} / ${end}`;
      element.style.paddingLeft = "";
      element.classList.add("cell");
      element.classList.toggle("header", place.header);
      element.dataset.table = table.key;
      element.dataset.row = String(place.row);
      element.dataset.column = String(place.column);
      if (place.align) element.style.textAlign = place.align;
    }

    const text = make("div", "text");
    if (block.kind === "atom") {
      text.contentEditable = "false";
      text.append(drawView(block.view ?? { kind: "text", text: block.type }, block.key));
    } else {
      text.append(...inline(block));
    }
    // The handle a person drags or taps to take the whole block (a list item's line stands for
    // the item).
    if (!cell && block.type !== "fold") {
      gutter.push(
        make("span", "handle", {
          title: "Select the block",
          "data-label": "⠿",
          style: `left:${level * 26 - 40}px`,
        }),
      );
    }
    // Labels in the gutter are drawn by CSS (`data-label`), not text: text before an editable
    // line ends the browser's composition there, as it would not in a native view.
    for (const part of gutter) part.contentEditable = "false";
    element.replaceChildren(...gutter, text);
  }

  private textOf(key: string): HTMLElement | null {
    return this.elements.get(key)?.querySelector<HTMLElement>(":scope > .text") ?? null;
  }

  pointAt(node: Node | null, offset: number): Point | null {
    if (!node || !this.root.contains(node)) return null;
    if (node === this.root) {
      const after = this.blocks[offset];
      if (after) return { block: after.key, offset: 0 };
      const last = this.blocks[this.blocks.length - 1];
      return last ? { block: last.key, offset: last.text.length } : null;
    }
    const element = (node instanceof HTMLElement ? node : node.parentElement)?.closest<HTMLElement>(
      ".block",
    );
    const key = element?.dataset.key;
    const block = key ? this.blocks[this.index(key)] : null;
    if (!element || !block) return null;
    const text = this.textOf(block.key)!;
    if (block.kind === "atom" || !text.contains(node)) return { block: block.key, offset: 0 };
    return { block: block.key, offset: unitsBefore(text, node, offset) };
  }

  private readSelection(): SelectionRange | null {
    const selection = document.getSelection();
    if (!selection || !selection.anchorNode) return null;
    const anchor = this.pointAt(selection.anchorNode, selection.anchorOffset);
    const head = this.pointAt(selection.focusNode, selection.focusOffset);
    if (!anchor || !head) return null;
    // The browser shows a selected object as a range around its element.
    if (selection.anchorNode === this.root && selection.focusNode === this.root) {
      const from = Math.min(selection.anchorOffset, selection.focusOffset);
      const block = this.blocks[from];
      if (
        block?.kind === "atom" &&
        Math.abs(selection.anchorOffset - selection.focusOffset) === 1
      ) {
        return { anchor: { block: block.key, offset: 0 }, head: { block: block.key, offset: 1 } };
      }
    }
    return { anchor, head };
  }

  private syncSelection(): SelectionRange | null {
    // Selected blocks or cells are the engine's: the browser shows no selection of its own,
    // until the mouse puts one.
    if (this.wholeSelected && !this.pointing) return this.selection;
    this.pointing = false;
    const read = this.readSelection();
    if (read && !sameRange(read, this.selection)) this.send({ type: "select", ...read });
    return this.selection;
  }

  // Blocks and cells selected as wholes are tinted; the caret is hidden meanwhile.
  private tint() {
    for (const element of this.root.querySelectorAll(".whole")) element.classList.remove("whole");
    const range = this.selection;
    if (!range?.blocks && !range?.cells) return;
    const a = this.index(range.anchor.block);
    const b = this.index(range.head.block);
    if (range.blocks) {
      for (let at = Math.min(a, b); at <= Math.max(a, b); at++)
        this.elements.get(this.blocks[at]!.key)?.classList.add("whole");
      return;
    }
    const place = (block: Block) => block.containers.find((c) => c.style.cell)?.style.cell;
    const from = place(this.blocks[a]!);
    const to = place(this.blocks[b]!);
    if (!from || !to) return;
    const table = this.elements.get(this.blocks[a]!.key)?.dataset.table;
    for (const block of this.blocks) {
      const cell = place(block);
      const element = this.elements.get(block.key);
      if (!cell || element?.dataset.table !== table) continue;
      const inside =
        cell.row >= Math.min(from.row, to.row) &&
        cell.row <= Math.max(from.row, to.row) &&
        cell.column >= Math.min(from.column, to.column) &&
        cell.column <= Math.max(from.column, to.column);
      if (inside) element?.classList.add("whole");
    }
  }

  // Shows the engine's selection: after a `select` the view did not make itself (a script's,
  // a host's).
  reveal() {
    this.showSelection();
  }

  private showSelection() {
    const range = this.selection;
    for (const element of this.root.querySelectorAll(".block.selected"))
      element.classList.remove("selected");
    if (!range || document.activeElement !== this.root) return;
    const selection = document.getSelection();
    if (!selection) return;
    this.applying = true;
    queueMicrotask(() => (this.applying = false));
    if (range.blocks || range.cells) {
      // Keys still come here: a collapsed selection in the first tinted block holds focus.
      const first = this.domAt({ block: range.anchor.block, offset: 0 });
      if (first) selection.setBaseAndExtent(first.node, first.offset, first.node, first.offset);
      return;
    }
    const block = this.blocks[this.index(range.anchor.block)]!;
    // An object is selected when the range covers it; a caret beside it is only a caret.
    const covers = range.anchor.offset !== range.head.offset;
    if (block.kind === "atom" && range.anchor.block === range.head.block && covers) {
      const at = this.index(block.key);
      this.elements.get(block.key)?.classList.add("selected");
      selection.setBaseAndExtent(this.root, at, this.root, at + 1);
    } else {
      const anchor = this.domAt(range.anchor);
      const head = this.domAt(range.head);
      if (anchor && head)
        selection.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
    }
  }

  domAt(point: Point): { node: Node; offset: number } | null {
    const block = this.blocks[this.index(point.block)]!;
    if (block.kind === "atom") {
      return { node: this.root, offset: this.index(block.key) + (point.offset > 0 ? 1 : 0) };
    }
    const text = this.textOf(point.block);
    return text ? nodeAt(text, point.offset) : null;
  }

  private ordered(range: SelectionRange): { from: Point; to: Point } {
    const a = this.index(range.anchor.block);
    const b = this.index(range.head.block);
    const forward = a < b || (a === b && range.anchor.offset <= range.head.offset);
    return forward
      ? { from: range.anchor, to: range.head }
      : { from: range.head, to: range.anchor };
  }

  // The word a keyboard says it replaces, all of it, also the letters that stay as they are.
  private targetOf(event: InputEvent) {
    const word = event.getTargetRanges()[0];
    const from = word && this.pointAt(word.startContainer, word.startOffset);
    const to = word && this.pointAt(word.endContainer, word.endOffset);
    return from && to ? { from, to } : null;
  }

  private beforeInput = (event: InputEvent) => {
    const type = event.inputType;
    if (event.isComposing || type === "insertCompositionText") return;
    const range = this.syncSelection();
    if (!range) return event.preventDefault();
    const { from, to } = this.ordered(range);
    const block = this.blocks[this.index(from.block)]!;
    const whole = this.wholeSelected;
    const inside = !whole && from.block === to.block && block.kind === "text";
    const collapsed = inside && from.offset === to.offset;
    const refuse = (intent: Loose<Intent>) => {
      event.preventDefault();
      this.send(intent);
    };

    if (type === "insertText" || type === "insertReplacementText") {
      if (type === "insertReplacementText") this.replaced = this.targetOf(event);
      if (inside) return;
      const text = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
      return refuse({ type: "edit", from: range.anchor, to: range.head, text, applied: false });
    }
    if (type === "insertParagraph") return refuse({ type: "split" });
    if (type === "insertLineBreak") return refuse({ type: "lineBreak" });
    if (type.startsWith("delete")) {
      const backward = !type.endsWith("Forward");
      const direction = backward ? "backward" : "forward";
      if (whole) return refuse({ type: "delete", direction, unit: "character" });
      if (!collapsed) {
        if (inside) return;
        return refuse({ type: "edit", from, to, text: "", applied: false });
      }
      const atEdge = backward ? from.offset === 0 : from.offset === block.text.length;
      if (!atEdge) return;
      return refuse({ type: "delete", direction, unit: "character" });
    }
    if (type === "insertFromPaste" || type === "insertFromDrop" || type === "insertFromYank") {
      const text = event.dataTransfer?.getData("text/plain") ?? "";
      const html = event.dataTransfer?.getData("text/html") ?? "";
      return refuse(html ? { type: "paste", text, html } : { type: "paste", text });
    }
    if (type === "historyUndo") return refuse({ type: "command", name: "undo" });
    if (type === "historyRedo") return refuse({ type: "command", name: "redo" });
    const format: Record<string, string> = {
      formatBold: "bold",
      formatItalic: "italic",
      formatStrikeThrough: "strike",
    };
    if (format[type]) return refuse({ type: "command", name: format[type] });
    event.preventDefault();
  };

  // The browser changed a block's text. What changed is read from the text itself, as an
  // adapter reads its text storage, and reported as already applied.
  private input = (event: Event) => {
    const selection = document.getSelection();
    const caret = selection ? this.pointAt(selection.focusNode, selection.focusOffset) : null;
    if (!caret) return;
    const index = this.index(caret.block);
    const held = this.blocks[index]!;
    const element = this.textOf(held.key);
    if (!element || held.kind !== "text") return;
    const text = readText(element);
    if (text === held.text) return;

    const tail = text.length - caret.offset;
    let to = held.text.length - tail;
    let from = 0;
    if (to >= 0 && held.text.slice(to) === text.slice(caret.offset)) {
      const limit = Math.min(to, caret.offset);
      while (from < limit && held.text.charCodeAt(from) === text.charCodeAt(from)) from++;
    } else {
      const shortest = Math.min(held.text.length, text.length);
      while (from < shortest && held.text.charCodeAt(from) === text.charCodeAt(from)) from++;
      let end = text.length;
      to = held.text.length;
      while (to > from && end > from && held.text.charCodeAt(to - 1) === text.charCodeAt(end - 1)) {
        to--;
        end--;
      }
    }
    const { replaced } = this;
    this.replaced = null;
    if (
      replaced?.from.block === held.key &&
      replaced.to.block === held.key &&
      text.startsWith(held.text.slice(0, replaced.from.offset)) &&
      text.endsWith(held.text.slice(replaced.to.offset))
    )
      [from, to] = [replaced.from.offset, replaced.to.offset];
    // The engine is told all an input method shows, not only the letters that changed.
    const { composed } = this;
    if (this.composing && composed?.block === held.key)
      [from, to] = [Math.min(from, composed.from), Math.max(to, composed.to)];
    const inserted = text.slice(from, text.length - (held.text.length - to));
    const at = { block: held.key, offset: from };
    // Typed where the browser just deleted: the deleted text's marks (editNatively's rule).
    const carried = this.carried;
    const marks =
      carried && samePoint(carried.at, at) && from === to && inserted ? carried.marks : undefined;
    this.blocks[index] = editNatively(held, from, to, inserted, marks);
    const deleted = !inserted && to > from ? { at, marks: marksAt(held, from) } : null;
    if (this.composing) this.composingIn = held.key;
    const atEnd = caret.offset === from + inserted.length;
    this.send({
      type: "edit",
      from: at,
      to: { block: held.key, offset: to },
      text: inserted,
      applied: true,
      composing: (event as InputEvent).isComposing || this.composing,
      ...(atEnd ? {} : { selection: { anchor: caret, head: caret } }),
    });
    this.carried = deleted;
    if (!this.composing) this.tidy(held.key);
  };

  // The browser puts typed text wherever its caret happened to be. When that is not where
  // the model's formatting says, the block is drawn again from the model.
  private tidy(key: string) {
    const block = this.blocks.find((candidate) => candidate.key === key);
    const element = this.textOf(key);
    if (!block || !element || block.kind !== "text") return;
    const wanted = make("div", "text");
    wanted.append(...inline(block));
    if (wanted.innerHTML === element.innerHTML) return;
    this.render(block);
    this.showSelection();
  }

  private compositionStart = () => {
    // The browser composes in one line of text: over whole blocks, cells or several lines, the engine
    // makes that line first.
    const range = this.selection;
    if (range && (this.wholeSelected || range.anchor.block !== range.head.block)) {
      this.send({ type: "edit", from: range.anchor, to: range.head, text: "", applied: false });
      this.showSelection();
    }
    this.dropped = false;
    this.composing = true;
    this.composingIn = null;
    this.resuming = false;
  };

  private compositionEnd = () => {
    if (this.dropped) return;
    this.composing = false;
    // The browser fires the last input of a composition before this event.
    queueMicrotask(() => {
      this.send({ type: "compositionEnd" });
      for (const key of this.deferred) {
        const index = this.blocks.findIndex((block) => block.key === key);
        if (index >= 0) this.render(this.blocks[index]!);
      }
      this.deferred.clear();
      if (this.selection) this.tidy(this.selection.head.block);
      this.showSelection();
    });
  };

  // Whether the caret is on the first or last line of its block's text, as a native view asks
  // its layout.
  private onEdgeLine(edge: "first" | "last"): boolean {
    const selection = document.getSelection();
    const range = this.selection;
    if (!selection?.rangeCount || !range) return false;
    const text = this.textOf(range.head.block);
    if (!text) return true;
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    const box = text.getBoundingClientRect();
    if (!caret.height) return true;
    return edge === "first"
      ? caret.top - box.top < caret.height * 0.75
      : box.bottom - caret.bottom < caret.height * 0.75;
  }

  // The keys "Keys an adapter sends" in README.md lists; the rest stay native.
  private sends(name: string, key: string): boolean {
    if (this.wholeSelected || name === "Escape") return true;
    const range = this.selection;
    if (!range) return false;
    const index = this.index(range.head.block);
    const block = this.blocks[index]!;
    const next = this.blocks[index + 1];
    const previous = this.blocks[index - 1];
    const inCell = block.containers.some((container) => container.style.cell);
    const collapsed = samePoint(range.anchor, range.head);
    const atEnd = range.head.offset === block.text.length;
    const atStart = range.head.offset === 0;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const down = key === "ArrowDown";
      if (!this.onEdgeLine(down ? "last" : "first") && block.kind === "text") return false;
      if (inCell) return true;
      if (name.startsWith("Shift-")) return false;
      if (down) {
        const lastOfContainer =
          !next ||
          next.containers.map((c) => c.key).join() !== block.containers.map((c) => c.key).join();
        if (block.code && collapsed && atEnd) return true;
        return next?.type === "fold" || ((block.code || block.kind === "atom") && lastOfContainer);
      }
      return previous?.type === "fold";
    }
    if (key === "ArrowRight" || key === "ArrowLeft") {
      const right = key === "ArrowRight";
      if (name === `Shift-${key}`) return inCell && collapsed && (right ? atEnd : atStart);
      if (name !== key || !collapsed) return false;
      if (right) {
        if (!atEnd) return false;
        const lastOfContainer =
          !next ||
          next.containers.map((c) => c.key).join() !== block.containers.map((c) => c.key).join();
        return next?.type === "fold" || ((block.code || block.kind === "atom") && lastOfContainer);
      }
      return atStart && previous?.type === "fold";
    }
    return false;
  }

  private keyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    this.resuming = false;
    const modified = event.metaKey || event.ctrlKey || event.altKey;
    let key = event.key;
    if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3).toLowerCase();
    if (/^Digit\d$/.test(event.code)) key = event.code.slice(5);
    if (["Meta", "Control", "Alt", "Shift"].includes(key)) return;
    const name = `${event.altKey ? "Alt-" : ""}${event.ctrlKey ? "Ctrl-" : ""}${event.metaKey ? "Meta-" : ""}${event.shiftKey ? "Shift-" : ""}${key}`;
    this.syncSelection();
    // Typed characters and Return arrive as input; with blocks selected they are intents too.
    const typing =
      !modified && (key.length === 1 || key === "Enter" || key === "Backspace" || key === "Delete");
    if (typing && !(this.wholeSelected && key.length > 1)) return;
    if (!modified && key !== "Tab" && !this.sends(name, key)) return;
    const update = this.send({ type: "key", key: name });
    if (update.handled || key === "Tab" || this.wholeSelected) event.preventDefault();
  };

  private click = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const control = target.closest<HTMLElement>("[data-event]");
    if (control?.dataset.target) {
      event.preventDefault();
      this.send({ type: "event", key: control.dataset.target, name: control.dataset.event! });
      return;
    }
    const handle = target.closest<HTMLElement>(".handle");
    const element = target.closest<HTMLElement>(".block");
    const key = element?.dataset.key;
    if (!key) return;
    const block = this.blocks[this.index(key)]!;
    if (block.kind !== "atom" && !handle) return;
    this.root.focus();
    // A block's handle (here: a click in its left margin with Alt) selects it as a block.
    this.send(
      handle
        ? {
            type: "select",
            anchor: { block: key, offset: 0 },
            head: { block: key, offset: 0 },
            blocks: true,
          }
        : { type: "select", anchor: { block: key, offset: 0 }, head: { block: key, offset: 1 } },
    );
    this.showSelection();
  };

  private mouseDown = () => {
    this.pointing = true;
    this.resuming = false;
  };

  private selectionChange = () => {
    if (this.applying || this.resuming || this.composing || document.activeElement !== this.root)
      return;
    if (this.wholeSelected && !this.pointing) return;
    this.pointing = false;
    const read = this.readSelection();
    if (!read || sameRange(read, this.selection)) return;
    this.send({ type: "select", ...read });
    for (const element of this.root.querySelectorAll(".block.selected"))
      element.classList.remove("selected");
  };
}

// An open callout has `style.fold` only where its definition says `foldable`; until every one
// does, its attributes say it folds.
const foldable = (container: Container) =>
  container.style.fold !== undefined ||
  (container.type === "callout" &&
    container.attrs.fold !== null &&
    container.attrs.fold !== undefined);
const folded = (container: Container) => container.style.fold === "closed";

function make(
  tag: string,
  className: string,
  attributes: Record<string, string> = {},
  text?: string,
) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

// A caret of someone else's: drawn in the text, never part of it.
function caretOf(decoration: Decoration): HTMLElement {
  const name = typeof decoration.attrs.name === "string" ? decoration.attrs.name : "";
  const caret = make("span", `caret deco-${decoration.group}`, {
    "data-caret": "",
    contenteditable: "false",
  });
  if (decoration.type === "placeholder")
    caret.append(make("span", "placeholder", { "data-label": String(decoration.attrs.text) }));
  if (name) caret.append(make("span", "caret-name", {}, name));
  return caret;
}

function inline(block: Block): Node[] {
  const { text, runs, atoms } = block;
  const decorations = block.decorations ?? [];
  const nodes: Node[] = [];
  const cuts = new Set<number>([0, text.length]);
  for (const run of runs) cuts.add(run.from).add(run.to);
  for (const decoration of decorations) cuts.add(decoration.from).add(decoration.to);
  for (let index = 0; index < text.length; index++) {
    if (text[index] === OBJECT || text[index] === LINE_BREAK) cuts.add(index).add(index + 1);
  }
  const carets = decorations.filter((decoration) => decoration.from === decoration.to);
  const edges = [...cuts].sort((a, b) => a - b);
  for (let index = 0; index < edges.length; index++) {
    const from = edges[index]!;
    for (const caret of carets) if (caret.from === from) nodes.push(caretOf(caret));
    if (index + 1 === edges.length) break;
    const to = edges[index + 1]!;
    const run = runs.find((candidate) => candidate.from <= from && candidate.to >= to);
    const marked = decorations
      .filter(
        (decoration) =>
          decoration.from <= from && decoration.to >= to && decoration.from < decoration.to,
      )
      .map((decoration) => `deco deco-${decoration.group} deco-${decoration.type}`);
    const classes = [...(run ? run.marks.map((mark) => `mark-${mark.type}`) : []), ...marked].join(
      " ",
    );
    if (text[from] === LINE_BREAK) {
      nodes.push(make("br", "", { "data-break": "" }));
    } else if (text[from] === OBJECT) {
      const atom = atoms.find((candidate) => candidate.at === from);
      const element = make("span", `atom ${classes}`, {
        "data-atom": "",
        contenteditable: "false",
      });
      element.append(drawView(atom?.view ?? { kind: "text", text: "?" }, null));
      nodes.push(element);
    } else if (classes) {
      nodes.push(make("span", classes, {}, text.slice(from, to)));
    } else {
      nodes.push(document.createTextNode(text.slice(from, to)));
    }
  }
  // An empty line, or one ending in a break, has no height without this.
  const last = text[text.length - 1];
  if (!text || last === "\n" || last === LINE_BREAK) nodes.push(make("br", "", { "data-pad": "" }));
  return nodes;
}

// `target`: the block a button in the drawing sends its event to (a fold row's "unfold").
function drawView(view: ViewNode, target: string | null): HTMLElement {
  switch (view.kind) {
    case "text":
      return make("span", `view-text ${view.style ?? "body"}`, {}, view.text);
    case "pill":
      return make("span", `pill ${view.tone ?? "neutral"}`, {}, view.text);
    case "rule":
      return make("hr", "");
    case "image":
      return make("img", "image", { src: view.src, alt: view.alt ?? "" });
    case "icon":
      return make("span", "icon", {}, view.name);
    case "button":
      return make(
        "button",
        "",
        target ? { "data-event": view.event, "data-target": target } : { "data-event": view.event },
        view.label,
      );
    case "stack": {
      const stack = make("span", `stack ${view.axis}`);
      stack.append(...view.children.map((child) => drawView(child, target)));
      return stack;
    }
    case "component": {
      if (view.name === "table") {
        const { rows } = view.props as { rows: string[][] };
        const table = make("table", "");
        for (const [index, cells] of rows.entries()) {
          const row = make("tr", "");
          row.append(...cells.map((cell) => make(index === 0 ? "th" : "td", "", {}, cell)));
          table.append(row);
        }
        return table;
      }
      return drawView(view.fallback, target);
    }
  }
}

const isCaret = (node: Node) => node instanceof HTMLElement && node.dataset.caret !== undefined;

export function readText(element: Node): string {
  if (element.nodeType === Node.TEXT_NODE) return (element as Text).data;
  if (!(element instanceof HTMLElement) || isCaret(element)) return "";
  if (element.dataset.atom !== undefined) return OBJECT;
  if (element.tagName === "BR") return element.dataset.break !== undefined ? LINE_BREAK : "";
  let text = "";
  for (const child of element.childNodes) text += readText(child);
  return text;
}

function unitsBefore(root: HTMLElement, node: Node, offset: number): number {
  let units = 0;
  let done = false;
  const visit = (current: Node) => {
    if (done) return;
    if (current.nodeType === Node.TEXT_NODE) {
      if (current === node) {
        units += offset;
        done = true;
      } else units += (current as Text).data.length;
      return;
    }
    if (!(current instanceof HTMLElement)) return;
    if (isCaret(current)) {
      if (current.contains(node)) done = true;
      return;
    }
    if (current.dataset.atom !== undefined) {
      if (current.contains(node)) done = true;
      else units += 1;
      return;
    }
    if (current.tagName === "BR") {
      if (current.dataset.break !== undefined) units += 1;
      return;
    }
    for (let index = 0; index < current.childNodes.length; index++) {
      if (current === node && index === offset) {
        done = true;
        return;
      }
      visit(current.childNodes[index]!);
      if (done) return;
    }
    if (current === node) done = true;
  };
  visit(root);
  return units;
}

function nodeAt(root: HTMLElement, offset: number): { node: Node; offset: number } {
  let left = offset;
  let found: { node: Node; offset: number } | null = null;
  const visit = (current: Node) => {
    if (found) return;
    if (current.nodeType === Node.TEXT_NODE) {
      const length = (current as Text).data.length;
      if (left <= length) found = { node: current, offset: left };
      else left -= length;
      return;
    }
    if (!(current instanceof HTMLElement) || isCaret(current)) return;
    const single = current.dataset.atom !== undefined || current.tagName === "BR";
    if (single) {
      const parent = current.parentNode!;
      const at = Array.prototype.indexOf.call(parent.childNodes, current);
      if (left === 0) found = { node: parent, offset: at };
      else if (current.dataset.pad === undefined) {
        left -= 1;
        if (left === 0 && !current.nextSibling) found = { node: parent, offset: at + 1 };
      }
      return;
    }
    for (const child of current.childNodes) visit(child);
  };
  visit(root);
  return found ?? { node: root, offset: root.childNodes.length };
}

const samePoint = (a: Point, b: Point) => a.block === b.block && a.offset === b.offset;

function sameRange(a: SelectionRange, b: SelectionRange | null) {
  return (
    !!b &&
    samePoint(a.anchor, b.anchor) &&
    samePoint(a.head, b.head) &&
    Boolean(a.blocks) === Boolean(b.blocks) &&
    Boolean(a.cells) === Boolean(b.cells)
  );
}
