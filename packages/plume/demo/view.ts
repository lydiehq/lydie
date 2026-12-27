import { editNatively, LINE_BREAK, OBJECT } from "../src/index";
import type { Block, Intent, Point, SelectionRange, Session, Update, ViewNode } from "../src/index";

type Loose<T> = T extends unknown ? Omit<T, "rev" | "seq"> : never;

export type Exchange = { intent: Loose<Intent> | null; update: Update; ms: number };

// An adapter for the browser that behaves like the native ones will: the browser's text
// input changes text inside a block by itself, everything else is refused and sent to the
// engine, and what the engine answers is applied block by block. No prosemirror-view.
export class DomView {
  private blocks: Block[] = [];
  private elements = new Map<string, HTMLElement>();
  private rev = 0;
  private selection: SelectionRange | null = null;
  private composing = false;
  private applying = false;
  // Blocks whose patch waited for a composition to end.
  private deferred = new Set<string>();
  private stop: () => void;

  constructor(
    private root: HTMLElement,
    private session: Session,
    private onExchange: (exchange: Exchange) => void,
  ) {
    const snapshot = session.snapshot();
    this.rev = snapshot.rev;
    this.blocks = [...snapshot.blocks];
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

  send(intent: Loose<Intent>): Update {
    const start = performance.now();
    const update = this.session.dispatch({ ...intent, rev: this.rev } as Intent);
    const ms = performance.now() - start;
    this.apply(update, intent.type === "select");
    this.onExchange({ intent, update, ms });
    return update;
  }

  private apply(update: Update, keepSelection = false) {
    this.rev = update.rev;
    this.selection = update.selection;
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
      // A composition must not have its text node replaced under it.
      if (this.composing && !patch.text && !patch.whole) this.deferred.add(block.key);
      else this.render(block);
    }
    if (!keepSelection && !this.composing) this.showSelection();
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
    block.containers.forEach((container, index) => {
      const { style } = container;
      const leads = index >= block.lead;
      if (style.fill) fill = style.fill;
      if (style.bar) {
        gutter.push(make("span", "bar", { style: `left:${level * 26 + 4}px` }));
        level++;
      }
      if (style.indent) level += style.indent;
      if (style.title && leads) gutter.push(make("span", "title", {}, style.title));
      if (style.marker && leads) {
        const marker = make("span", `marker ${style.marker.kind}`, {
          style: `left:${(level - 1) * 26}px`,
        });
        if (style.marker.kind === "bullet") marker.textContent = "•";
        if (style.marker.kind === "number") marker.textContent = `${style.marker.value}.`;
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

    const text = make("div", "text");
    if (block.kind === "atom") {
      text.contentEditable = "false";
      text.append(drawView(block.view ?? { kind: "text", text: block.type }));
    } else {
      text.append(...inline(block));
    }
    for (const part of gutter) part.contentEditable = "false";
    element.replaceChildren(...gutter, text);
  }

  private textOf(key: string): HTMLElement | null {
    return this.elements.get(key)?.querySelector<HTMLElement>(":scope > .text") ?? null;
  }

  private pointAt(node: Node | null, offset: number): Point | null {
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
    const read = this.readSelection();
    if (read && !sameRange(read, this.selection)) this.send({ type: "select", ...read });
    return this.selection;
  }

  private showSelection() {
    const range = this.selection;
    for (const element of this.root.querySelectorAll(".block.selected"))
      element.classList.remove("selected");
    if (!range || document.activeElement !== this.root) return;
    const selection = document.getSelection();
    if (!selection) return;
    const block = this.blocks[this.index(range.anchor.block)]!;
    this.applying = true;
    if (block.kind === "atom" && range.anchor.block === range.head.block) {
      const at = this.index(block.key);
      this.elements.get(block.key)?.classList.add("selected");
      selection.setBaseAndExtent(this.root, at, this.root, at + 1);
    } else {
      const anchor = this.domAt(range.anchor);
      const head = this.domAt(range.head);
      if (anchor && head)
        selection.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
    }
    queueMicrotask(() => (this.applying = false));
  }

  private domAt(point: Point): { node: Node; offset: number } | null {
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

  private beforeInput = (event: InputEvent) => {
    const type = event.inputType;
    if (event.isComposing || type === "insertCompositionText") return;
    const range = this.syncSelection();
    if (!range) return event.preventDefault();
    const { from, to } = this.ordered(range);
    const block = this.blocks[this.index(from.block)]!;
    const inside = from.block === to.block && block.kind === "text";
    const collapsed = inside && from.offset === to.offset;
    const refuse = (intent: Loose<Intent>) => {
      event.preventDefault();
      this.send(intent);
    };

    if (type === "insertText" || type === "insertReplacementText") {
      if (inside) return;
      return refuse({ type: "edit", from, to, text: event.data ?? "", applied: false });
    }
    if (type === "insertParagraph") return refuse({ type: "split" });
    if (type === "insertLineBreak") return refuse({ type: "lineBreak" });
    if (type.startsWith("delete")) {
      const backward = !type.endsWith("Forward");
      if (!collapsed) {
        if (inside) return;
        return refuse({ type: "edit", from, to, text: "", applied: false });
      }
      const atEdge = backward ? from.offset === 0 : from.offset === block.text.length;
      if (!atEdge) return;
      return refuse({
        type: "delete",
        direction: backward ? "backward" : "forward",
        unit: "character",
      });
    }
    if (type === "insertFromPaste" || type === "insertFromDrop" || type === "insertFromYank") {
      return refuse({ type: "paste", text: event.dataTransfer?.getData("text/plain") ?? "" });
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
    const inserted = text.slice(from, text.length - (held.text.length - to));
    this.blocks[index] = editNatively(held, from, to, inserted);
    this.send({
      type: "edit",
      from: { block: held.key, offset: from },
      to: { block: held.key, offset: to },
      text: inserted,
      applied: true,
      composing: (event as InputEvent).isComposing || this.composing,
    });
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
    this.composing = true;
  };

  private compositionEnd = () => {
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

  private keyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    const modified = event.metaKey || event.ctrlKey || event.altKey;
    if (!modified && event.key !== "Tab") return;
    let key = event.key;
    if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3).toLowerCase();
    if (/^Digit\d$/.test(event.code)) key = event.code.slice(5);
    if (["Meta", "Control", "Alt", "Shift"].includes(key)) return;
    const name = `${event.altKey ? "Alt-" : ""}${event.ctrlKey ? "Ctrl-" : ""}${event.metaKey ? "Meta-" : ""}${event.shiftKey ? "Shift-" : ""}${key}`;
    this.syncSelection();
    const update = this.send({ type: "key", key: name });
    if (update.handled || event.key === "Tab") event.preventDefault();
  };

  private click = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const control = target.closest<HTMLElement>("[data-event]");
    if (control?.dataset.target) {
      event.preventDefault();
      this.send({ type: "event", key: control.dataset.target, name: control.dataset.event! });
      return;
    }
    const element = target.closest<HTMLElement>(".block.atom");
    if (element?.dataset.key) {
      const key = element.dataset.key;
      this.root.focus();
      this.send({
        type: "select",
        anchor: { block: key, offset: 0 },
        head: { block: key, offset: 1 },
      });
      this.showSelection();
    }
  };

  private selectionChange = () => {
    if (this.applying || this.composing || document.activeElement !== this.root) return;
    const read = this.readSelection();
    if (!read || sameRange(read, this.selection)) return;
    this.send({ type: "select", ...read });
    for (const element of this.root.querySelectorAll(".block.selected"))
      element.classList.remove("selected");
  };
}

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

function inline(block: Block): Node[] {
  const { text, runs, atoms } = block;
  const nodes: Node[] = [];
  const cuts = new Set<number>([0, text.length]);
  for (const run of runs) cuts.add(run.from).add(run.to);
  for (let index = 0; index < text.length; index++) {
    if (text[index] === OBJECT || text[index] === LINE_BREAK) cuts.add(index).add(index + 1);
  }
  const edges = [...cuts].sort((a, b) => a - b);
  for (let index = 0; index + 1 < edges.length; index++) {
    const from = edges[index]!;
    const to = edges[index + 1]!;
    const run = runs.find((candidate) => candidate.from <= from && candidate.to >= to);
    const classes = run ? run.marks.map((mark) => `mark-${mark.type}`).join(" ") : "";
    if (text[from] === LINE_BREAK) {
      nodes.push(make("br", "", { "data-break": "" }));
    } else if (text[from] === OBJECT) {
      const atom = atoms.find((candidate) => candidate.at === from);
      const element = make("span", `atom ${classes}`, {
        "data-atom": "",
        contenteditable: "false",
      });
      element.append(drawView(atom?.view ?? { kind: "text", text: "?" }));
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

function drawView(view: ViewNode): HTMLElement {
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
      return make("button", "", { "data-event": view.event }, view.label);
    case "stack": {
      const stack = make("span", `stack ${view.axis}`);
      stack.append(...view.children.map(drawView));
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
      return drawView(view.fallback);
    }
  }
}

function readText(element: Node): string {
  if (element.nodeType === Node.TEXT_NODE) return (element as Text).data;
  if (!(element instanceof HTMLElement)) return "";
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
    if (!(current instanceof HTMLElement)) return;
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

function sameRange(a: SelectionRange, b: SelectionRange | null) {
  return (
    !!b &&
    a.anchor.block === b.anchor.block &&
    a.anchor.offset === b.anchor.offset &&
    a.head.block === b.head.block &&
    a.head.offset === b.head.offset
  );
}
