import { history, redoDepth, undoDepth } from "prosemirror-history";
import { Fragment, Mark, Slice } from "prosemirror-model";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { EditorState, NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, Plugin, Transaction } from "prosemirror-state";
import { canSplit, ReplaceStep, StepMap } from "prosemirror-transform";
import type { Mappable } from "prosemirror-transform";

import type { DecorationSpec } from "./decorations";
import type { Definitions } from "./define";
import { runInputRules } from "./input-rules";
import type { InputRule } from "./input-rules";
import { normalizeKey } from "./keys";
import { TextModel } from "./model";
import { diff, editNatively } from "./patch";
import type { Block, FormatState, Intent, Point, SelectionRange, Snapshot, Update } from "./types";

export type CommandFactory = (args: unknown) => Command;

export type Preset = {
  definitions: Definitions;
  keymap?: Record<string, Command>;
  commands?: Record<string, CommandFactory>;
  // Commands whose availability every update reports, for toolbars.
  track?: string[];
  inputRules?: InputRule[];
};

export type SessionConfig = Preset & {
  schema: Schema;
  // A document or its JSON. Without one, the schema's smallest valid document.
  doc?: PMNode | unknown;
  plugins?: Plugin[];
  history?: boolean;
  // Decides what "Mod" means in key names.
  mac?: boolean;
};

type EditIntent = Extract<Intent, { type: "edit" }>;

// One document being edited. The session lives where the view lives, so `dispatch` answers
// before the next keystroke: an adapter is never ahead of the engine by more than the edit it
// is reporting.
export class Session {
  state: EditorState;
  rev = 0;
  private model: TextModel;
  private shown: readonly Block[];
  // Blocks the view changed itself, as the view now holds them.
  private edited = new Map<string, Block>();
  private stale = new Set<string>();
  private composing: { from: number; to: number } | null = null;
  // The input rule that made the last transaction, and where the caret was before it.
  private ruled: { tr: Transaction; selection: Selection } | null = null;
  private lost = false;
  // Plain typing changes nothing a toolbar shows, so what commands can run is kept across it.
  private plain = false;
  private couldRun: Record<string, boolean> | null = null;
  private keymap = new Map<string, Command>();
  private listeners = new Set<(update: Update) => void>();

  constructor(private config: SessionConfig) {
    const { schema } = config;
    const doc =
      config.doc === undefined
        ? schema.topNodeType.createAndFill()!
        : isNode(config.doc)
          ? config.doc
          : schema.nodeFromJSON(config.doc);
    this.state = EditorState.create({
      doc,
      plugins: [...(config.history === false ? [] : [history()]), ...(config.plugins ?? [])],
    });
    for (const [key, command] of Object.entries(config.keymap ?? {})) {
      this.keymap.set(normalizeKey(key, config.mac ?? false), command);
    }
    this.model = new TextModel(doc, config.definitions);
    this.shown = this.model.blocks;
  }

  get blocks(): readonly Block[] {
    this.model.update(this.state.doc);
    return this.model.blocks;
  }

  // Everything a view needs to start. Also how a view that lost track starts over.
  snapshot(): Snapshot {
    this.model.update(this.state.doc);
    this.model.takeUnchanged();
    this.shown = this.model.blocks;
    this.edited.clear();
    this.stale.clear();
    this.lost = false;
    return {
      rev: this.rev,
      blocks: this.model.blocks,
      selection: this.selection(),
      format: this.format(),
    };
  }

  dispatch(intent: Intent): Update {
    const ack = intent.seq ?? null;
    if (intent.rev !== undefined && intent.rev !== this.rev) this.lost = true;
    const handled = this.lost ? false : this.handle(intent);
    return this.flush(ack, handled);
  }

  // Changes that do not come from the view: collaboration, the host app.
  transact(tr: Transaction): Update {
    this.apply(tr);
    return this.broadcast();
  }

  // Replaces one named group ("find", "threads", "presence"). The decorations then follow
  // their text through every change; one whose text is deleted is dropped, a caret stays.
  setDecorations(group: string, decorations: readonly DecorationSpec[]): Update {
    this.model.update(this.state.doc);
    this.model.decorate(group, decorations);
    return this.broadcast();
  }

  // Where each group's decorations are now, in positions of the current document.
  get decorations(): Map<string, DecorationSpec[]> {
    return this.model.decorationSpecs();
  }

  private broadcast(): Update {
    const update = this.flush(null, true);
    for (const listener of this.listeners) listener(update);
    return update;
  }

  subscribe(listener: (update: Update) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  can(name: string, args?: unknown): boolean {
    const factory = this.config.commands?.[name];
    return factory ? factory(args)(this.state) : false;
  }

  // What a copy or a cut puts on the clipboard.
  copy(range?: SelectionRange): { text: string; fragment: unknown } | null {
    const selection = range ? this.toSelection(range.anchor, range.head) : this.state.selection;
    if (!selection) return null;
    const slice = selection.content();
    return {
      text: slice.content.textBetween(0, slice.content.size, "\n", "\uFFFC"),
      fragment: slice.toJSON(),
    };
  }

  private apply = (tr: Transaction) => {
    this.ruled = null;
    const { state, transactions } = this.state.applyTransaction(tr);
    for (const applied of transactions) {
      if (!applied.docChanged) continue;
      const mapping = mappingOf(applied);
      if (this.composing) {
        const from = mapping.map(this.composing.from, 1);
        const to = mapping.map(this.composing.to, -1);
        this.composing = to > from ? { from, to } : null;
      }
      this.model.mapDecorations(mapping);
    }
    this.state = state;
  };

  private handle(intent: Intent): boolean {
    switch (intent.type) {
      case "edit":
        return this.edit(intent);
      case "compositionEnd":
        this.composing = null;
        this.inputRules();
        return true;
      case "select": {
        const selection = this.toSelection(intent.anchor, intent.head);
        if (!selection) return this.lose();
        if (!selection.eq(this.state.selection)) this.apply(this.state.tr.setSelection(selection));
        return true;
      }
      case "split":
        return this.key("Enter");
      case "lineBreak":
        return this.key("Shift-Enter");
      case "delete":
        return this.delete(intent.direction, intent.unit);
      case "key":
        return this.key(intent.key);
      case "paste":
        return this.paste(intent.text, intent.fragment);
      case "command": {
        const factory = this.config.commands?.[intent.name];
        return factory ? factory(intent.args)(this.state, this.apply) : false;
      }
      case "event": {
        this.model.update(this.state.doc);
        const pos =
          intent.offset === undefined
            ? this.model.locate(intent.key)?.pos
            : this.model.toPos({ block: intent.key, offset: intent.offset });
        const node = pos === undefined || pos === null ? null : this.state.doc.nodeAt(pos);
        if (pos === undefined || pos === null || !node) return false;
        const handler = this.config.definitions.blocks[node.type.name]?.on?.[intent.name];
        return handler
          ? handler({ node, pos, payload: intent.payload })(this.state, this.apply)
          : false;
      }
    }
  }

  private lose() {
    this.lost = true;
    return false;
  }

  private key(name: string): boolean {
    const command = this.keymap.get(normalizeKey(name, this.config.mac ?? false));
    return command ? command(this.state, this.apply) : false;
  }

  private edit(intent: EditIntent): boolean {
    this.model.update(this.state.doc);
    const { text } = intent;
    let a = this.model.toPos(intent.from);
    let b = this.model.toPos(intent.to);
    if (a === null || b === null) return this.lose();
    let { from, to } = intent;
    if (a > b) {
      [a, b] = [b, a];
      [from, to] = [to, from];
    }

    const doc = this.state.doc;
    const $a = doc.resolve(a);
    const parent = $a.parent;
    const code = parent.type.spec.code === true;
    const inside = from.block === to.block && parent.isTextblock;

    if (intent.applied) {
      const block = inside && (code || !text.includes("\n")) ? this.blockShown(from.block) : null;
      if (block && to.offset <= block.text.length) {
        this.edited.set(block.key, editNatively(block, from.offset, to.offset, text));
      } else {
        // The view changed more than one block's text: its blocks are sent again whole.
        let within = false;
        for (const shown of this.shown) {
          if (shown.key === from.block) within = true;
          if (within) this.stale.add(shown.key);
          if (shown.key === to.block) break;
        }
      }
    }

    const typed =
      this.state.storedMarks ??
      (a === b ? $a.marks() : ($a.marksAcross(doc.resolve(b)) ?? Mark.none));
    const marks = typed.filter((mark) => parent.type.allowsMarkType(mark.type));
    const { schema } = this.config;
    const tr = this.state.tr;
    let end: number;
    if (!parent.isTextblock) {
      tr.insertText(text, a, b);
      end = tr.mapping.map(b);
    } else {
      const lines = code ? [text] : text.split("\n");
      if (b > a) tr.delete(a, b);
      end = a;
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        if (index > 0 && canSplit(tr.doc, end)) {
          tr.split(end);
          end += 2;
        }
        if (line) {
          tr.insert(end, schema.text(line, marks));
          end += line.length;
        }
      }
    }
    if (!tr.docChanged) return true;
    tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
    this.apply(tr);
    this.composing = intent.composing && inside ? { from: end - text.length, to: end } : null;

    if (intent.selection) {
      const selection = this.toSelection(intent.selection.anchor, intent.selection.head);
      if (selection && !selection.eq(this.state.selection)) {
        this.apply(this.state.tr.setSelection(selection));
      }
    }
    const ruled = text && !intent.composing ? this.inputRules() : false;
    this.plain = !ruled && !intent.selection && !this.stale.size;
    return true;
  }

  private blockShown(key: string): Block | null {
    const edited = this.edited.get(key);
    if (edited) return edited;
    for (const block of this.shown)
      if (block.key === key) return block.kind === "text" ? block : null;
    return null;
  }

  private inputRules() {
    const rules = this.config.inputRules;
    if (!rules?.length || this.composing) return false;
    const tr = runInputRules(this.state, rules);
    if (!tr) return false;
    const { selection } = this.state;
    this.apply(tr);
    this.ruled = { tr, selection };
    return true;
  }

  // Backspace right after an input rule takes the rule back and leaves what was typed, as
  // prosemirror-inputrules' undoInputRule does. The typed text is still in the document
  // before the rule, so inverting the rule's steps is enough.
  private undoRule(): boolean {
    const ruled = this.ruled;
    if (!ruled) return false;
    const { tr: rule, selection } = ruled;
    const tr = this.state.tr;
    for (let index = rule.steps.length - 1; index >= 0; index--) {
      tr.step(rule.steps[index]!.invert(rule.docs[index]!));
    }
    this.apply(tr.setSelection(selection.map(tr.doc, StepMap.empty)));
    return true;
  }

  private delete(direction: "backward" | "forward", unit: "character" | "word" | "line"): boolean {
    if (direction === "backward" && unit === "character" && this.undoRule()) return true;
    if (unit === "character" && this.key(direction === "backward" ? "Backspace" : "Delete")) {
      return true;
    }
    const { selection } = this.state;
    if (!selection.empty) {
      this.apply(this.state.tr.deleteSelection());
      return true;
    }
    const $cursor = selection.$from;
    if (!$cursor.parent.isTextblock) return false;
    const start = $cursor.start();
    const text = $cursor.parent.textBetween(0, $cursor.parent.content.size, undefined, "\uFFFC");
    // An inline node with content makes offsets and positions differ; leave those to the keymap.
    if (text.length !== $cursor.parent.content.size) return false;
    const at = $cursor.parentOffset;
    const target = boundary(text, at, direction, unit);
    if (target === at) return false;
    this.apply(this.state.tr.delete(start + Math.min(at, target), start + Math.max(at, target)));
    return true;
  }

  private paste(text: string | undefined, fragment: unknown): boolean {
    const { schema } = this.config;
    const { state } = this;
    if (fragment !== undefined && fragment !== null) {
      const slice = isSliceJSON(fragment)
        ? Slice.fromJSON(schema, fragment)
        : new Slice(Fragment.fromJSON(schema, fragment), 0, 0);
      this.apply(state.tr.replaceSelection(slice));
      return true;
    }
    if (!text) return false;
    const parent = state.selection.$from.parent;
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const textblock = schema.topNodeType.contentMatch.defaultType;
    if (lines.length === 1 || parent.type.spec.code || !textblock?.isTextblock) {
      this.apply(state.tr.insertText(lines.join("\n")));
      return true;
    }
    const blocks = lines.map((line) => textblock.create(null, line ? schema.text(line) : null));
    this.apply(state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1)));
    return true;
  }

  private flush(ack: number | null, handled: boolean): Update {
    this.model.update(this.state.doc);
    const next = this.model.blocks;
    if (this.lost) {
      this.rev++;
      const { rev, blocks, selection, format } = this.snapshot();
      this.composing = null;
      return {
        rev,
        ack,
        handled: false,
        reset: blocks,
        patches: [],
        selection,
        composing: null,
        format,
      };
    }
    const patches = diff(this.shown, next, this.stale, this.edited, this.model.takeUnchanged());
    this.shown = next;
    this.edited.clear();
    this.stale.clear();
    if (patches.length) this.rev++;
    return {
      rev: this.rev,
      ack,
      handled,
      reset: null,
      patches,
      selection: this.selection(),
      composing: this.composingRange(),
      format: this.format(),
    };
  }

  private composingRange() {
    if (!this.composing) return null;
    const from = this.model.toPoint(this.composing.from, 1);
    const to = this.model.toPoint(this.composing.to, -1);
    if (!from || !to || from.block !== to.block) return null;
    return { block: from.block, from: from.offset, to: to.offset };
  }

  private toSelection(anchor: Point, head: Point): Selection | null {
    this.model.update(this.state.doc);
    const a = this.model.toPos(anchor);
    const h = this.model.toPos(head);
    if (a === null || h === null) return null;
    const doc = this.state.doc;
    if (anchor.block === head.block && this.model.kindOf(anchor.block) === "atom") {
      return NodeSelection.create(doc, this.model.locate(anchor.block)!.pos);
    }
    const $a = doc.resolve(a);
    const $h = doc.resolve(h);
    if ($a.parent.inlineContent && $h.parent.inlineContent) return new TextSelection($a, $h);
    return TextSelection.between($a, $h);
  }

  private selection(): SelectionRange | null {
    const { anchor, head } = this.state.selection;
    const forward = anchor <= head;
    const from = this.model.toPoint(anchor, forward ? 1 : -1);
    const to = this.model.toPoint(head, forward ? -1 : 1);
    return from && to ? { anchor: from, head: to } : null;
  }

  private format(): FormatState {
    const { state } = this;
    const { selection } = state;
    const { $from, from, to, empty } = selection;
    let marks: string[];
    if (empty) {
      marks = (state.storedMarks ?? $from.marks()).map((mark) => mark.type.name);
    } else {
      marks = [];
      for (const name in state.schema.marks) {
        if (state.doc.rangeHasMark(from, to, state.schema.marks[name]!)) marks.push(name);
      }
    }
    const node = selection instanceof NodeSelection ? selection.node : $from.parent;
    const containers: string[] = [];
    for (let depth = 1; depth < $from.depth; depth++) containers.push($from.node(depth).type.name);
    let can = this.plain ? this.couldRun : null;
    if (!can) {
      can = {};
      for (const name of this.config.track ?? []) can[name] = this.can(name);
    }
    this.couldRun = can;
    this.plain = false;
    return {
      marks,
      block:
        node.isTextblock || node.isAtom || node.isLeaf
          ? { type: node.type.name, attrs: node.attrs }
          : null,
      containers,
      can,
      canUndo: undoDepth(state) > 0,
      canRedo: redoDepth(state) > 0,
    };
  }
}

// A binding that replaces the whole document (Yjs does) would map every position into the
// replaced range. Mapping through what actually differs keeps decorations on their text.
function mappingOf(tr: Transaction): Mappable {
  const step = tr.steps.length === 1 ? tr.steps[0] : null;
  if (!(step instanceof ReplaceStep) || step.from > 0 || step.to < tr.before.content.size) {
    return tr.mapping;
  }
  const start = tr.before.content.findDiffStart(tr.doc.content);
  if (start === null) return StepMap.empty;
  let { a, b } = tr.before.content.findDiffEnd(tr.doc.content)!;
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {
    a += overlap;
    b += overlap;
  }
  return new StepMap([start, a - start, b - start]);
}

function isNode(value: unknown): value is PMNode {
  return typeof value === "object" && value !== null && "nodeSize" in value && "type" in value;
}

function isSliceJSON(value: unknown) {
  return typeof value === "object" && value !== null && !Array.isArray(value) && "content" in value;
}

const WORD = /[\p{L}\p{N}_]/u;

function boundary(text: string, at: number, direction: "backward" | "forward", unit: string) {
  if (unit === "line") return direction === "backward" ? 0 : text.length;
  const step = direction === "backward" ? -1 : 1;
  const charAt = (index: number) => (direction === "backward" ? text[index - 1] : text[index]);
  let index = at;
  if (unit === "character") {
    const code = text.charCodeAt(direction === "backward" ? at - 1 : at);
    if (Number.isNaN(code)) return at;
    const paired =
      direction === "backward"
        ? code >= 0xdc00 && code <= 0xdfff
        : code >= 0xd800 && code <= 0xdbff;
    return Math.max(0, Math.min(text.length, at + step * (paired ? 2 : 1)));
  }
  while (charAt(index) !== undefined && !WORD.test(charAt(index)!)) index += step;
  while (charAt(index) !== undefined && WORD.test(charAt(index)!)) index += step;
  return index;
}
