import { closeHistory, history } from "prosemirror-history";
import { Fragment, Mark, Slice } from "prosemirror-model";
import type { Node as PMNode, ResolvedPos, Schema } from "prosemirror-model";
import {
  AllSelection,
  EditorState,
  NodeSelection,
  Plugin,
  Selection,
  TextSelection,
} from "prosemirror-state";
import type { Command, Transaction } from "prosemirror-state";
import { canSplit, Mapping, ReplaceStep, StepMap } from "prosemirror-transform";
import type { Mappable } from "prosemirror-transform";

import { BlockSelection, selectsBlocks } from "./block-selection";
import { topLevelChanges } from "./changes";
import type { Changes } from "./changes";
import { caretOutOf } from "./commands/folds";
import { REREAD } from "./decorations";
import type { DecorationSpec } from "./decorations";
import { own } from "./define";
import type { Definitions } from "./define";
import { installFastIndex } from "./fast-index";
import { Finder } from "./find";
import type { FindRequest } from "./find";
import { Availability, canRun, formatState } from "./format";
import { CellSelection, overTables } from "./grid";
import { stateAfter } from "./hypothetical";
import {
  firesOnReturn,
  INPUT_RULE,
  isPartOfTyping,
  linkBeforeBreak,
  runInputRules,
  undoInputRule,
} from "./input-rules";
import type { AppliedRule, InputRule } from "./input-rules";
import { normalizeKey } from "./keys";
import { betweenCharacters, selectingCharacters } from "./line-change";
import { plainText } from "./lines";
import { TextModel } from "./model";
import { leavesValid, pasteSlice, pasteText, readFragment } from "./paste";
import { diff, editNatively, marksAt } from "./patch";
import { findQuote, quoteOf, readDocument } from "./quote";
import type { Quote } from "./quote";
import { request, requestsOf } from "./requests";
import type {
  Attrs,
  Block,
  FindStatus,
  FormatState,
  Intent,
  MarkValue,
  Point,
  Request,
  SelectionRange,
  Snapshot,
  Update,
} from "./types";

export type CommandFactory = (args: unknown) => Command;

export type Preset = {
  definitions: Definitions;
  keymap?: Record<string, Command>;
  commands?: Record<string, CommandFactory>;
  // Commands whose availability every update reports, for toolbars.
  track?: string[];
  inputRules?: InputRule[];
  // ProseMirror plugins the behaviour needs (appendTransaction rules). A session's `plugins`
  // replace them when spread over a preset: list both.
  plugins?: Plugin[];
  // Tried before the default paste. `fragment` is what was copied as ProseMirror content, `text`
  // the plain text; either may be missing. `own`: it was copied in a ProseMirror editor.
  paste?: (
    state: EditorState,
    clip: { text: string | null; fragment: Slice | null; own?: boolean },
  ) => Transaction | null;
  // HTML from the pasteboard as content, for a `paste` with `html` and no `fragment`
  // (`htmlClipboard` in `@lydie/plume/html` reads it without a DOM); null leaves the text.
  parseHTML?: (html: string) => Slice | null;
  // What `copy` puts on the pasteboard as HTML.
  toHTML?: (slice: Slice) => string;
};

// Whether there is something to undo and redo, where undo is not prosemirror-history's.
export type UndoState = {
  canUndo(state: EditorState): boolean;
  canRedo(state: EditorState): boolean;
};

export type SessionConfig = Preset & {
  schema: Schema;
  // A document or its JSON. Without one, the schema's smallest valid document.
  doc?: PMNode | unknown;
  history?: boolean;
  // What `Update.format` says about undo when `history` is false (collaboration).
  undo?: UndoState;
  // Decides what "Mod" means in key names.
  mac?: boolean;
  // False: the person may select and copy, and nothing they do changes the document; `transact`
  // still does. Default true.
  editable?: boolean;
  // What an empty top-level line says while the caret is in it (a decoration of the group
  // "placeholder"). Without it the view gets none.
  placeholder?: string;
};

// A decoration by what the host knows: positions, points in the view's blocks, or a quoted passage.
export type DecorationInput = { id: string; type: string; attrs?: Attrs } & (
  { from: number; to: number } | { anchor: Point; head: Point } | { quote: Quote }
);

type EditIntent = Extract<Intent, { type: "edit" }>;
type Carried = { block: string; offset: number; marks: readonly MarkValue[] };

// A paste whose result would not fit the schema, or that ProseMirror cannot place at all, is none.
function fitting(paste: () => Transaction | null): Transaction | null {
  try {
    const tr = paste();
    return tr && leavesValid(tr) ? tr : null;
  } catch {
    return null;
  }
}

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
  // Numbers the compositions, for the history: one is one step to undo, however long it takes.
  private composition = 0;
  // The input rule that made the last transaction, and where the caret was before it.
  private ruled: AppliedRule | null = null;
  private lost = false;
  // What the view gives text typed where it just deleted text itself (`editNatively`).
  private carried: Carried | null = null;
  // Plain typing changes nothing a toolbar shows, so what commands can run is kept across it.
  private plain = false;
  private available = new Availability();
  private keymap = new Map<string, Command>();
  private listeners = new Set<(update: Update) => void>();
  private afterListeners = new Set<(intent: Intent) => void>();
  private requests: Request[] = [];
  private dispatching = false;
  private reported: PMNode;
  private canEdit: boolean;
  // The change from elsewhere a read-only session lets through, and whether it refused one of
  // the person's since the last intent.
  private outside: Transaction | null = null;
  private refused = false;
  private finder: Finder | null = null;
  private placeholder: DecorationSpec | null = null;
  private unplaced: string[] = [];

  constructor(private config: SessionConfig) {
    installFastIndex();
    const { schema } = config;
    const doc =
      config.doc === undefined
        ? schema.topNodeType.createAndFill()!
        : isNode(config.doc)
          ? config.doc
          : schema.nodeFromJSON(config.doc);
    this.canEdit = config.editable !== false;
    this.state = EditorState.create({
      doc,
      plugins: [
        ...(config.history === false ? [] : [history()]),
        ...(config.plugins ?? []),
        // Also asked about what plugins append, so a trailing paragraph is not added either.
        new Plugin({ filterTransaction: (tr) => this.canEdit || this.allows(tr) }),
      ],
    });
    for (const [key, command] of Object.entries(config.keymap ?? {})) {
      this.keymap.set(normalizeKey(key, config.mac ?? false), command);
    }
    this.model = new TextModel(doc, config.definitions, true);
    this.shown = this.model.blocks;
    this.reported = doc;
  }

  get definitions(): Definitions {
    return this.config.definitions;
  }

  get editable(): boolean {
    return this.canEdit;
  }

  setEditable(editable: boolean) {
    this.canEdit = editable;
  }

  // In a read-only session: what comes from elsewhere, and what changes neither the document
  // nor the marks to type with, nor asks the host for something to put in the document.
  private allows(tr: Transaction): boolean {
    if (tr === this.outside) return true;
    return (
      !tr.docChanged && !tr.storedMarksSet && !requestsOf(tr).some((asked) => asked.type === "host")
    );
  }

  // What changed at the top level since the last call (since opening, the first time), for a
  // host that saves only that: null when nothing did.
  changes(): Changes | null {
    const { doc } = this.state;
    const changes = topLevelChanges(this.reported.content, doc.content);
    this.reported = doc;
    return changes;
  }

  get blocks(): readonly Block[] {
    this.model.update(this.state.doc);
    return this.model.blocks;
  }

  // Everything a view needs to start. Also how a view that lost track starts over. With `first`,
  // only about so many blocks from the start, to show a long page at once; the rest is not even
  // made. `more` gives it, and so does the next Update of any other kind.
  snapshot(first?: number): Snapshot {
    const { model } = this;
    if (first !== undefined && model.partial && model.doc === this.state.doc) {
      if (!model.blocks.length) model.grow(first);
    } else model.update(this.state.doc);
    this.follow();
    const selection = this.selection();
    model.takeUnchanged();
    this.shown = model.blocks;
    this.edited.clear();
    this.stale.clear();
    this.lost = false;
    return {
      rev: this.rev,
      blocks: model.blocks,
      selection,
      format: this.format(),
      ...(model.partial ? { more: true } : {}),
    };
  }

  // The next `count` blocks (all of them without it) after a `snapshot` that gave the first.
  more(count?: number): Update {
    const { model } = this;
    if (count === undefined || !model.partial || model.doc !== this.state.doc)
      return this.flush(null, true);
    const after = this.shown[this.shown.length - 1]?.key ?? null;
    const insert = [...model.grow(count)];
    model.takeUnchanged();
    this.shown = model.blocks;
    this.rev++;
    return {
      ...this.answer(null, true),
      patches: [{ type: "splice", after, remove: [], insert }],
      ...(model.partial ? { more: true } : {}),
    };
  }

  dispatch(intent: Intent): Update {
    const ack = intent.seq ?? null;
    if (intent.rev !== undefined && intent.rev !== this.rev) this.lost = true;
    const carried = this.carried;
    this.carried = null;
    this.refused = false;
    this.dispatching = true;
    let handled: boolean;
    try {
      handled = this.lost ? false : this.handle(intent, carried);
      for (const listener of this.afterListeners) listener(intent);
    } finally {
      this.dispatching = false;
    }
    return this.flush(ack, handled && !this.refused);
  }

  // Several changes from elsewhere (`transact`, `setDecorations`) answered in one Update.
  batch(run: () => void): Update {
    if (this.dispatching) {
      run();
      return this.unsent();
    }
    this.dispatching = true;
    try {
      run();
    } finally {
      this.dispatching = false;
    }
    return this.broadcast();
  }

  // Called once per intent, after all its transactions and before its Update is made: what a
  // binding publishes about the selection goes here, not in every transaction.
  afterDispatch(listener: (intent: Intent) => void): () => void {
    this.afterListeners.add(listener);
    return () => this.afterListeners.delete(listener);
  }

  // Changes that do not come from the view: collaboration, the host app. During a dispatch
  // (from a plugin or an `afterDispatch` listener) they arrive in that dispatch's Update, and
  // this one has no patches.
  transact(tr: Transaction): Update {
    const { outside } = this;
    this.outside = tr;
    try {
      this.apply(this.composing ? this.keepingCaretInComposition(tr) : selectingCharacters(tr));
    } finally {
      this.outside = outside;
    }
    return this.dispatching ? this.unsent() : this.broadcast();
  }

  // What someone else puts in right after the composed text would take the caret with it, and a caret
  // outside the text ends the composition.
  private keepingCaretInComposition(tr: Transaction): Transaction {
    const { composing } = this;
    const { selection } = this.state;
    if (!composing || !selection.empty || !tr.docChanged || tr.selectionSet) return tr;
    if (selection.head < composing.from || selection.head > composing.to) return tr;
    const from = tr.mapping.map(composing.from, 1);
    const to = tr.mapping.map(composing.to, -1);
    if (to <= from) return tr;
    const head = Math.max(from, tr.mapping.map(selection.head, -1));
    return tr.setSelection(TextSelection.create(tr.doc, head));
  }

  // Replaces one named group ("find", "threads", "presence"). The decorations then follow
  // their text through every change; one whose text is deleted is dropped, a caret stays.
  setDecorations(group: string, decorations: readonly DecorationInput[]): Update {
    this.model.update(this.state.doc);
    this.model.decorate(group, this.placed(decorations));
    return this.dispatching ? this.unsent() : this.broadcast();
  }

  // Those that are nowhere in the document are left out and named in the Update.
  private placed(decorations: readonly DecorationInput[]): DecorationSpec[] {
    const specs: DecorationSpec[] = [];
    let read: ReturnType<typeof readDocument> | undefined;
    this.unplaced = [];
    for (const decoration of decorations) {
      if ("from" in decoration) {
        specs.push(decoration);
        continue;
      }
      const { id, type, attrs } = decoration;
      let range: { from: number; to: number } | null;
      if ("quote" in decoration) {
        read ??= readDocument(this.state.doc, this.config.definitions);
        range = findQuote(read, decoration.quote);
      } else {
        const from = this.model.toPos(decoration.anchor);
        const to = this.model.toPos(decoration.head);
        range = from === null || to === null ? null : { from, to };
      }
      if (range) specs.push({ id, type, ...range, ...(attrs ? { attrs } : {}) });
      else this.unplaced.push(id);
    }
    return specs;
  }

  // The passage in `range` (by default the selection) as a quote, for a comment on it; null
  // when it holds no text.
  quote(range?: SelectionRange): Required<Quote> | null {
    const selection = range ? this.toSelection(range.anchor, range.head) : this.state.selection;
    if (!selection) return null;
    const read = readDocument(this.state.doc, this.config.definitions);
    return quoteOf(read, selection.from, selection.to);
  }

  // Find in the page. The matches are the decorations of the group "find" and follow every
  // change; `Update.find` says how many there are and where the current one is. A fold that hides
  // the current match is open in the view until the find moves on or ends; it opens in the
  // document only when the person goes into it.
  find(asked: FindRequest): Update {
    this.model.update(this.state.doc);
    if ("close" in asked) {
      const at = asked.select ? this.finder?.matches[this.finder.current] : undefined;
      this.finder = null;
      this.model.decorate("find", []);
      if (at) {
        this.openFolds(at.from);
        const { doc } = this.state;
        this.apply(this.state.tr.setSelection(TextSelection.create(doc, at.from, at.to)));
      }
      this.model.update(this.state.doc);
      this.model.conceal("find");
    } else {
      const { from } = this.state.selection;
      this.finder ??= new Finder(this.state.doc, this.config.definitions, from);
      if ("query" in asked) this.finder.search(asked.query);
      else this.finder.step(asked.step);
      this.model.decorate("find", this.finder.decorations());
      const at = this.finder.matches[this.finder.current];
      this.model.conceal("find", ...(at ? [at.from] : []));
      if (at) this.model.reveal(at.from, "find");
    }
    return this.dispatching ? this.unsent() : this.broadcast();
  }

  private findStatus(): { find?: FindStatus } {
    const { finder, model } = this;
    if (!finder) return {};
    const { query, matches, current } = finder;
    const match = matches[current];
    const anchor = match ? model.toPoint(match.from, 1) : null;
    let head = match ? model.toPoint(match.to, -1) : null;
    // Inside a table drawn as one object: the object.
    if (anchor && model.kindOf(anchor.block) === "atom") head = { block: anchor.block, offset: 1 };
    const at = anchor && head ? { anchor, head } : null;
    return { find: { query, count: matches.length, current, at } };
  }

  // Decorations the session makes itself, brought in step with the document and the caret.
  private follow() {
    const { finder, model } = this;
    if (finder) {
      const held = model.decorationsIn("find");
      finder.update(this.state.doc, held);
      if (!finder.isShown(held)) model.decorate("find", finder.decorations());
    }
    const placeholder = this.placeholderNow();
    if (
      placeholder?.from !== this.placeholder?.from ||
      placeholder?.attrs!.text !== this.placeholder?.attrs!.text
    )
      model.decorate("placeholder", placeholder ? [placeholder] : []);
    this.placeholder = placeholder;
  }

  private placeholderNow(): DecorationSpec | null {
    const { placeholder, definitions } = this.config;
    if (!placeholder || !this.canEdit) return null;
    const { selection } = this.state;
    const { $from } = selection;
    const node = $from.parent;
    if (!(selection instanceof TextSelection) || !selection.empty || node.content.size) return null;
    const definition = definitions.blocks[node.type.name];
    const own = definition?.tier === "text" ? definition.placeholder?.(node) : undefined;
    if (own === undefined && ($from.depth !== 1 || node.type.spec.code)) return null;
    const { pos } = $from;
    const attrs = { text: own ?? placeholder };
    return { id: "placeholder", type: "placeholder", from: pos, to: pos, attrs };
  }

  // Opens in the document the folds around `pos` that a find opened in the view, as the person
  // would by their marker, but not as something of theirs to undo.
  private openFolds(pos: number) {
    const point = this.model.toPoint(pos, 1);
    if (!this.canEdit || !point) return;
    for (const key of this.model.revealedAround(point.block)) {
      const found = this.model.locate(key);
      if (!found) continue;
      const unfold = this.config.definitions.blocks[found.node.type.name]?.on?.unfold;
      unfold?.({ ...found, payload: undefined })(this.state, (tr) =>
        this.apply(tr.setMeta("addToHistory", false)),
      );
    }
    this.model.update(this.state.doc);
  }

  // The caret is in what a fold hides (the callout it was in was folded, or undo put it there):
  // the container is selected instead, so nothing out of sight is typed in or deleted.
  private leaveFold(): boolean {
    const { selection, doc } = this.state;
    if (!this.canEdit || !(selection instanceof TextSelection) || !selection.empty) return false;
    this.model.update(doc);
    const hiding = this.model.hiding(selection.head);
    if (!hiding) return false;
    const { pos, node } = hiding;
    if (!NodeSelection.isSelectable(node)) return false;
    this.apply(this.state.tr.setSelection(NodeSelection.create(doc, pos)));
    return true;
  }

  // A container made closed around the caret (`[!note]- ` typed) is open in the view while the
  // caret is in it, so what is typed next is seen. One that was there and is closed around the caret
  // stays closed.
  private openForCaret() {
    const { model } = this;
    const { selection } = this.state;
    model.conceal("caret", selection.anchor, selection.head);
    if (!this.canEdit || !(selection instanceof TextSelection)) return;
    const hiding = model.hiding(selection.head);
    if (!hiding) return;
    const { key, node } = hiding;
    const known = this.shown.some((block) =>
      block.containers.some((held) => held.key === key && held.type === node.type.name),
    );
    if (!known) model.reveal(selection.head, "caret");
  }

  // A composition is where the caret is: when the selection goes elsewhere, or to whole blocks, it is
  // over, with the text it had. No rule runs, as none was asked for with a `compositionEnd`.
  private endLeftComposition() {
    if (!this.composing) return;
    const { from, to } = this.composing;
    const { selection } = this.state;
    const inside = selection.from >= from && selection.to <= to;
    if (!inside || !(selection instanceof TextSelection)) this.composing = null;
  }

  // Where each group's decorations are now, in positions of the current document.
  get decorations(): Map<string, DecorationSpec[]> {
    return this.model.decorationSpecs();
  }

  // Says nothing of a find: its matches follow the document only once the whole change is made.
  private unsent(): Update {
    this.model.update(this.state.doc);
    const format = this.formatWith(this.available.get(this.state, this.config));
    return { ...this.answer(null, true, format, false), requests: [] };
  }

  // An Update without patches.
  private answer(
    ack: number | null,
    handled: boolean,
    format = this.format(),
    find = true,
  ): Update {
    const unplaced = this.unplaced;
    this.unplaced = [];
    return {
      rev: this.rev,
      ack,
      handled,
      reset: null,
      patches: [],
      selection: this.selection(),
      composing: this.composingRange(),
      format,
      requests: this.requests.splice(0),
      ruled: this.ruledName(),
      ...(find ? this.findStatus() : {}),
      ...(unplaced.length ? { unplaced } : {}),
    };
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
    return this.canEdit && canRun(this.state, this.config, name, args);
  }

  // What a copy or a cut puts on the clipboard.
  copy(range?: SelectionRange): { text: string; fragment: unknown; html?: string } | null {
    const selection = range ? this.toSelection(range.anchor, range.head) : this.state.selection;
    if (!selection) return null;
    const slice = selection.content();
    const copied = {
      text: plainText(slice.content, "\uFFFC"),
      fragment: slice.toJSON(),
    };
    return this.config.toHTML ? { ...copied, html: this.config.toHTML(slice) } : copied;
  }

  // The transactions applied: `tr` and what plugins appended to it.
  private apply = (tr: Transaction): readonly Transaction[] => {
    this.ruled = null;
    let caret = this.state.selection.head;
    const { state, transactions } = this.state.applyTransaction(tr);
    if (!transactions.length) this.refused = true;
    for (const applied of transactions) {
      const asked = requestsOf(applied);
      if (asked.length) this.requests.push(...asked);
      if (!applied.docChanged) continue;
      const isReread = applied === this.outside || applied.getMeta(REREAD) === true;
      const mapping = mappingOf(applied, isReread);
      if (this.composing) this.composing = composedAfter(this.composing, caret, applied, mapping);
      this.model.mapDecorations(mapping);
      caret = applied.selection.head;
    }
    this.state = state;
    return transactions;
  };

  private handle(intent: Intent, carried: Carried | null): boolean {
    switch (intent.type) {
      case "edit":
        return this.edit(intent, carried);
      case "compositionEnd":
        this.composing = null;
        this.inputRules();
        return true;
      case "select": {
        this.model.update(this.state.doc);
        for (const point of [intent.anchor, intent.head]) {
          const pos = this.model.toPos(point);
          if (pos !== null && this.model.revealedAround(point.block).length) this.openFolds(pos);
        }
        const selection = this.toSelection(intent.anchor, intent.head, intent.blocks === true);
        if (!selection) return this.lose();
        if (!selection.eq(this.state.selection)) this.apply(this.state.tr.setSelection(selection));
        else this.carried = carried;
        return true;
      }
      case "split":
        this.leaveFold();
        return this.key("Enter");
      case "lineBreak":
        return this.leaveFold() || this.key("Shift-Enter");
      case "delete":
        return this.leaveFold() || this.delete(intent.direction, intent.unit);
      case "key": {
        const name = normalizeKey(intent.key, this.config.mac ?? false);
        const deletes = name === "Backspace" || name === "Delete";
        if (this.leaveFold() && deletes) return true;
        return (name === "Backspace" && this.undoRule()) || this.key(intent.key);
      }
      case "paste":
        if (this.leaveFold()) return true;
        return this.paste(intent.text, intent.fragment, intent.html);
      case "command": {
        const factory = own(this.config.commands, intent.name);
        if (!factory) return false;
        if (intent.block === undefined) return factory(intent.args)(this.state, this.apply);
        return this.onBlock(intent.block, factory(intent.args));
      }
      case "event": {
        this.model.update(this.state.doc);
        const pos =
          intent.offset === undefined
            ? this.model.locate(intent.key)?.pos
            : this.model.toPos({ block: intent.key, offset: intent.offset });
        const node = pos === undefined || pos === null ? null : this.state.doc.nodeAt(pos);
        if (pos === undefined || pos === null || !node) return false;
        // A reader's folds are the view's alone.
        if (!this.canEdit && (intent.name === "unfold" || intent.name === "toggle"))
          return this.model.toggleFold(intent.key);
        if (intent.name === "toggle" && this.model.closeForCaret(intent.key)) {
          this.apply(caretOutOf(this.state.tr, pos));
          return true;
        }
        const handler = own(this.config.definitions.blocks[node.type.name]?.on, intent.name);
        return handler
          ? handler({ node, pos, payload: intent.payload })(this.state, this.apply)
          : false;
      }
    }
  }

  // Runs `command` as if the selection were on the block, then puts the selection back where it
  // was, mapped through what the command changed.
  private onBlock(key: string, command: Command): boolean {
    this.model.update(this.state.doc);
    const found = this.model.locate(key);
    if (!found) return false;
    const { pos, node } = found;
    const { state } = this;
    const on = node.isTextblock
      ? TextSelection.create(state.doc, pos + 1)
      : NodeSelection.isSelectable(node)
        ? NodeSelection.create(state.doc, pos)
        : null;
    if (!on) return false;
    let made: Transaction | null = null;
    const ran = command(stateAfter(state, state.tr.setSelection(on)), (tr) => (made = tr));
    if (!made) return ran;
    const done = made as Transaction;
    // An undo on a shared page is no block's, and is on the page already: as steps of its own it is written again.
    if (done.getMeta(REREAD)) {
      this.apply(done);
      return ran;
    }
    const tr = state.tr;
    for (const step of done.steps) tr.step(step);
    request(tr, ...requestsOf(done));
    this.apply(tr.setSelection(state.selection.map(tr.doc, tr.mapping)));
    return ran;
  }

  private lose() {
    this.lost = true;
    return false;
  }

  // Return typed as a newline where a rule takes it in, as TipTap's rules ran on Enter.
  private ruleOnReturn(): boolean {
    const rules = this.config.inputRules;
    if (!this.canEdit || !rules || this.composing || !firesOnReturn(this.state, rules))
      return false;
    this.apply(this.state.tr.insertText("\n"));
    return this.inputRules();
  }

  private key(name: string): boolean {
    if (normalizeKey(name, false) === "Enter" && this.ruleOnReturn()) return true;
    const command = this.keymap.get(normalizeKey(name, this.config.mac ?? false));
    if (!command) return false;
    const before = this.state;
    let made: Transaction | null = null;
    const ran = command(before, (tr) => {
      made = tr;
      this.apply(tr);
    });
    const breaks = /^(Shift-)?Enter$/.test(normalizeKey(name, false));
    const tr =
      made && breaks && this.canEdit
        ? linkBeforeBreak(before, made, this.state, this.config.inputRules ?? [])
        : null;
    if (tr) this.apply(tr);
    return ran;
  }

  private edit(intent: EditIntent, carried: Carried | null): boolean {
    const { selection: selected } = this.state;
    if (selectsBlocks(selected)) {
      if (intent.applied) this.resend(intent);
      return false;
    }
    // Whole cells, and all of the page: no view can change those itself, so what one
    // says it did (`applied`) is put back, and the text goes in their place as if it had asked.
    if (selected instanceof CellSelection || selected instanceof AllSelection) {
      if (intent.applied) this.resend(intent);
      const tr = this.overWhole(selected, intent.text);
      if (intent.composing) tr.setMeta("composition", ++this.composition);
      this.apply(tr);
      this.composeBefore(intent);
      return true;
    }
    this.model.update(this.state.doc);
    const { text } = intent;
    let a = this.model.toPos(intent.from);
    let b = this.model.toPos(intent.to);
    if (a === null || b === null) return this.lose();
    if (intent.from.block === intent.to.block && this.model.isFold(intent.from.block)) {
      this.stale.add(intent.from.block);
      this.leaveFold();
      return false;
    }
    a = this.outOfFold(intent.from, a);
    b = this.outOfFold(intent.to, b);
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
        const typedAt =
          carried?.block === block.key &&
          carried.offset === from.offset &&
          to.offset === from.offset;
        const marks = typedAt ? carried.marks : undefined;
        this.edited.set(block.key, editNatively(block, from.offset, to.offset, text, marks));
        if (!text && to.offset > from.offset) {
          this.carried = {
            block: block.key,
            offset: from.offset,
            marks: marksAt(block, from.offset),
          };
        }
      } else {
        // The view changed more than one block's text.
        this.resend({ from, to });
      }
    }

    // What the view already shows is put back by the patches the blocks above get.
    if (!this.canEdit) {
      this.carried = null;
      this.refused = true;
      return false;
    }

    const typed =
      this.state.storedMarks ??
      (a === b ? $a.marks() : ($a.marksAcross(doc.resolve(b)) ?? Mark.none));
    const marks = typed.filter((mark) => parent.type.allowsMarkType(mark.type));
    // Text typed after a deletion takes the deleted text's marks, as prosemirror-view has it.
    const deleted = !text && inside && b > a ? $a.marksAcross(doc.resolve(b)) : null;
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
      // The last is put in like one alone: the history goes by the last step, to tell what is typed next to it.
      const before = lines.length > 3 ? lines.slice(0, -1) : [];
      const many = before.length ? linesAtOnce(tr.doc.resolve(end), before, marks) : null;
      if (many) {
        tr.step(new ReplaceStep(end, end, many));
        end += many.size;
      }
      for (let index = many ? before.length : 0; index < lines.length; index++) {
        const line = lines[index]!;
        if (index > 0 && canSplit(tr.doc, end)) {
          tr.split(end);
          end += 2;
        } else if (index > 0) {
          const type = schema.nodes[this.config.definitions.lineBreak];
          tr.insert(end, type ? type.create() : schema.text(" ", marks));
          end += 1;
        }
        if (line) {
          tr.insert(end, schema.text(line, marks));
          end += line.length;
        }
      }
    }
    if (!tr.docChanged) return true;
    tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
    if (deleted) tr.ensureMarks(deleted);
    if (intent.composing) {
      if (!this.composing) this.composition++;
      tr.setMeta("composition", this.composition);
    }
    this.apply(tr);
    this.composing = null;
    if (inside && intent.composing) this.composing = { from: end - text.length, to: end };
    else this.composeBefore(intent);

    if (intent.selection) {
      const selection = this.toSelection(intent.selection.anchor, intent.selection.head);
      if (selection && !selection.eq(this.state.selection)) {
        this.apply(this.state.tr.setSelection(selection));
      }
    }
    const ruled = text && !intent.composing ? this.inputRules() : false;
    this.plain = inside && !ruled && !intent.selection && !this.stale.size;
    return true;
  }

  // What is typed in place of whole cells or the page.
  private overWhole(selection: Selection, text: string): Transaction {
    const { tr } = this.state;
    if (!text) return tr.deleteSelection();
    // The whole page: what comes in its place starts anew, as after Backspace on it.
    if (selection instanceof AllSelection) return tr.insertText(text);
    return tr.replaceSelectionWith(this.config.schema.text(text));
  }

  // An input method's text that the engine put in, before the caret: the next one replaces it.
  private composeBefore({ composing, text }: EditIntent) {
    if (!composing || !text) return;
    const { $head, empty } = this.state.selection;
    const start = $head.parentOffset - text.length;
    if (!empty || !$head.parent.isTextblock || start < 0) return;
    if ($head.parent.textBetween(start, $head.parentOffset, undefined, "\uFFFC") !== text) return;
    this.composing = { from: $head.pos - text.length, to: $head.pos };
  }

  // The view's blocks from one point to the other are sent again whole.
  private resend({ from, to }: { from: Point; to: Point }) {
    const ends = new Set([from.block, to.block]);
    let within = false;
    for (const { key } of this.shown) {
      const end = ends.has(key);
      if (end || within) this.stale.add(key);
      if (end && (within || ends.size === 1)) break;
      if (end) within = true;
    }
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
    if (!this.canEdit || !rules?.length || this.composing) return false;
    const tr = runInputRules(this.state, rules);
    if (!tr) return false;
    if (isPartOfTyping(tr)) {
      this.apply(tr);
      return true;
    }
    // Its own undo step, as TipTap made it: undo right after it leaves the text typed.
    closeHistory(tr);
    const { selection } = this.state;
    const applied = this.apply(tr);
    const name = tr.getMeta(INPUT_RULE) as unknown;
    this.ruled = {
      tr,
      selection,
      appended: applied.slice(1),
      ...(typeof name === "string" ? { name } : {}),
    };
    return true;
  }

  private ruledName(): string | null {
    return this.ruled ? (this.ruled.name ?? "inputRule") : null;
  }

  private undoRule(): boolean {
    if (!this.ruled) return false;
    this.apply(undoInputRule(this.state, this.ruled));
    return true;
  }

  private delete(direction: "backward" | "forward", unit: "character" | "word" | "line"): boolean {
    if (direction === "backward" && unit === "character" && this.undoRule()) return true;
    if (unit === "character" && this.key(direction === "backward" ? "Backspace" : "Delete")) {
      return true;
    }
    const { selection } = this.state;
    if (!selection.empty) {
      this.deleteKeepingMarks(selection.from, selection.to);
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
    this.deleteKeepingMarks(start + Math.min(at, target), start + Math.max(at, target));
    return true;
  }

  // What the platform does with a deletion no key handled, as prosemirror-view reads it back:
  // inside a block, text typed next takes the deleted text's marks.
  private deleteKeepingMarks(from: number, to: number) {
    const { doc } = this.state;
    const $from = doc.resolve(from);
    const $to = doc.resolve(to);
    const tr = this.state.tr.delete(from, to);
    const marks = $from.sameParent($to) && $from.parent.isTextblock ? $from.marksAcross($to) : null;
    if (marks) tr.ensureMarks(marks);
    this.apply(tr);
  }

  private paste(text: string | undefined, fragment: unknown, html: string | undefined): boolean {
    const { schema } = this.config;
    const { state } = this;
    const slice =
      fragment === undefined || fragment === null
        ? html && this.config.parseHTML
          ? this.config.parseHTML(html)
          : null
        : readFragment(schema, fragment);
    const own = Boolean(slice) && (!html || html.includes("data-pm-slice"));
    const pasted = (fragment: Slice | null) =>
      this.config.paste?.(state, { text: text ?? null, fragment, own }) ??
      (fragment ? pasteSlice(state, fragment) : text ? pasteText(state, text) : null);
    let tr = slice ? fitting(() => pasted(slice)) : null;
    tr ??= pasted(null);
    if (!tr) return false;
    this.apply(tr);
    return true;
  }

  private flush(ack: number | null, handled: boolean): Update {
    this.model.update(this.state.doc);
    this.endLeftComposition();
    this.openForCaret();
    this.follow();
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
        requests: this.requests.splice(0),
        ruled: null,
        ...this.findStatus(),
      };
    }
    const patches = diff(this.shown, next, this.stale, this.edited, this.model.takeUnchanged());
    this.shown = next;
    this.edited.clear();
    this.stale.clear();
    if (patches.length) this.rev++;
    return { ...this.answer(ack, handled), patches };
  }

  private composingRange() {
    if (!this.composing) return null;
    const from = this.model.toPoint(this.composing.from, 1);
    const to = this.model.toPoint(this.composing.to, -1);
    if (!from || !to || from.block !== to.block) return null;
    return { block: from.block, from: from.offset, to: to.offset };
  }

  private toSelection(anchor: Point, head: Point, blocks = false): Selection | null {
    this.model.update(this.state.doc);
    const a = this.model.toPos(anchor);
    const h = this.model.toPos(head);
    if (a === null || h === null) return null;
    const doc = this.state.doc;
    if (!blocks && anchor.block !== head.block) {
      const over = this.overFolds(anchor, head, a, h);
      if (over) return over;
    }
    if (blocks) {
      const around = BlockSelection.around(doc, Math.min(a, h), Math.max(a, h));
      if (!around || a <= h) return around;
      return new BlockSelection(doc, around.headBlock, around.anchorBlock);
    }
    if (anchor.block === head.block && this.model.kindOf(anchor.block) === "atom") {
      return NodeSelection.create(doc, this.model.locate(anchor.block)!.pos);
    }
    const cells = CellSelection.across(doc, a, h);
    if (cells) return cells;
    const widened = overTables(doc, a, h);
    if (widened) return widened;
    const [$a, $h] = [a, h].map((pos) => doc.resolve(betweenCharacters(doc.resolve(pos)))) as [
      ResolvedPos,
      ResolvedPos,
    ];
    if ($a.parent.inlineContent && $h.parent.inlineContent) return new TextSelection($a, $h);
    return TextSelection.between($a, $h);
  }

  // A range that ends on a fold's row covers the container, and one that starts before it does
  // not: never a part of what it hides.
  private outOfFold(point: Point, pos: number): number {
    if (!this.model.isFold(point.block)) return pos;
    const { pos: start, node } = this.model.locate(point.block)!;
    if (point.offset > 0) return start + node.nodeSize;
    return this.model.hiding(pos)?.shown ? pos : start;
  }

  private overFolds(anchor: Point, head: Point, a: number, h: number): Selection | null {
    const { model } = this;
    if (!model.isFold(anchor.block) && !model.isFold(head.block)) return null;
    const { doc } = this.state;
    // The nearest text in view, as a text selection needs: past the container or before it.
    const near = (pos: number, dir: 1 | -1): number | null => {
      for (const way of [dir, -dir as 1 | -1]) {
        let found = Selection.findFrom(doc.resolve(pos), way, true);
        for (let hiding; found && (hiding = model.hiding(found.head));) {
          const edge = way > 0 ? hiding.pos + hiding.node.nodeSize : hiding.pos;
          found = Selection.findFrom(doc.resolve(edge), way, true);
        }
        if (found) return found.head;
      }
      return null;
    };
    const from = near(this.outOfFold(anchor, a), anchor.offset > 0 ? 1 : -1);
    const to = near(this.outOfFold(head, h), head.offset > 0 ? 1 : -1);
    return from === null || to === null ? null : TextSelection.create(doc, from, to);
  }

  private selection(): SelectionRange | null {
    const { selection } = this.state;
    if (selection instanceof BlockSelection) {
      const first = this.model.toPoint(selection.from, 1);
      const last = this.model.toPoint(selection.to, -1);
      if (!first || !last) return null;
      const forward = selection.anchorBlock <= selection.headBlock;
      return forward
        ? { anchor: first, head: last, blocks: true }
        : { anchor: last, head: first, blocks: true };
    }
    if (selection instanceof CellSelection) {
      const { $anchorCell, $headCell } = selection;
      const anchor = this.model.toPoint($anchorCell.pos + 1, 1);
      const head = this.model.toPoint($headCell.pos + $headCell.nodeAfter!.nodeSize - 1, -1);
      return anchor && head ? { anchor, head, cells: true } : null;
    }
    const { anchor, head } = selection;
    const forward = anchor <= head;
    const from = this.model.toPoint(anchor, forward ? 1 : -1);
    const to = this.model.toPoint(head, forward ? -1 : 1);
    return from && to ? { anchor: from, head: to } : null;
  }

  private format(): FormatState {
    const can =
      (this.plain && this.available.last()) || this.available.get(this.state, this.config);
    this.plain = false;
    return this.formatWith(can);
  }

  private formatWith(can: FormatState["can"]): FormatState {
    const format = formatState(this.state, this.config, can);
    if (this.canEdit) return format;
    const none = Object.fromEntries(Object.keys(can).map((name) => [name, false]));
    return { ...format, can: none, canUndo: false, canRedo: false };
  }
}

// What splitting the block at `$at` for each line and typing it would put there, or null where the block
// may not be split as often as it takes. Each split makes the page's list of blocks again.
function linesAtOnce($at: ResolvedPos, lines: readonly string[], marks: readonly Mark[]) {
  const { parent, doc } = $at;
  if ($at.depth === 0 || !canSplit(doc, $at.pos)) return null;
  const after = $at.node(-1).contentMatchAt($at.indexAfter(-1));
  if (after.matchType(parent.type) !== after) return null;
  const { schema } = parent.type;
  const blocks = lines.map((line) =>
    parent.copy(line ? Fragment.from(schema.text(line, marks)) : Fragment.empty),
  );
  return new Slice(Fragment.fromArray(blocks), 1, 1);
}

// A binding replaces a whole block, or the whole document, for a letter in it, which would map every
// position into the replaced range. Mapping through what actually differs keeps the composition and the
// decorations on their text.
function mappingOf(tr: Transaction, isReread: boolean): Mapping {
  const mapping = new Mapping();
  tr.steps.forEach((step, index) => {
    const before = tr.docs[index]!;
    const replaces = step instanceof ReplaceStep && step.to > step.from && step.slice.size > 0;
    const whole = replaces && step.from === 0 && step.to === before.content.size;
    mapping.appendMap(
      replaces && (whole || isReread)
        ? differing(before, tr.docs[index + 1] ?? tr.doc)
        : step.getMap(),
    );
  });
  return mapping;
}

function differing(before: PMNode, after: PMNode): StepMap {
  const start = before.content.findDiffStart(after.content);
  if (start === null) return StepMap.empty;
  let { a, b } = before.content.findDiffEnd(after.content)!;
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {
    a += overlap;
    b += overlap;
  }
  return new StepMap([start, a - start, b - start]);
}

type Composed = { from: number; to: number };

// Where the composed text is after a change. A binding knows where the caret went, also when the line changed
// on both sides of it: the text is still around it then.
function composedAfter(
  { from, to }: Composed,
  caret: number,
  tr: Transaction,
  mapping: Mappable,
): Composed | null {
  const { before, doc, selection, selectionSet } = tr;
  if (selectionSet && selection.empty && caret >= from && caret <= to) {
    const start = selection.head - (caret - from);
    const end = start + (to - from);
    const inPage = start >= 0 && end <= doc.content.size;
    const text = (page: PMNode, a: number, b: number) => page.textBetween(a, b, "\n", "\uFFFC");
    if (inPage && text(doc, start, end) === text(before, from, to)) return { from: start, to: end };
  }
  const [start, end] = [mapping.map(from, 1), mapping.map(to, -1)];
  return end > start ? { from: start, to: end } : null;
}

function isNode(value: unknown): value is PMNode {
  return typeof value === "object" && value !== null && "nodeSize" in value && "type" in value;
}

const WORD = /[\p{L}\p{N}_]/u;

// One emoji as keyboards delete it, whole: with its skin tone or variation, a keycap, a flag of two letters or
// of tags, and people joined into one. Its length, or 0 where a character is all there is to delete.
const ONE = "\\p{Emoji}(?:\\p{Emoji_Modifier}|\\uFE0F\\u20E3?|[\\u{E0020}-\\u{E007E}]+\\u{E007F})?";
const EMOJI = `${ONE}(?:\\u200D${ONE})*`;
const EMOJI_BEFORE = new RegExp(`(?:${EMOJI})$`, "u");
const EMOJI_AFTER = new RegExp(`^(?:${EMOJI})`, "u");
const LETTERS_BEFORE = /\p{Regional_Indicator}+$/u;
const FLAG_AFTER = /^\p{Regional_Indicator}{2}/u;
// More than any emoji has.
const FAR = 64;

function emojiAt(text: string, at: number, direction: "backward" | "forward"): number {
  if (direction === "forward") {
    const after = text.slice(at, at + FAR);
    return (FLAG_AFTER.exec(after) ?? EMOJI_AFTER.exec(after))?.[0].length ?? 0;
  }
  const before = text.slice(Math.max(0, at - FAR), at);
  // Two letters are a flag, counted from the first of them.
  const letters = LETTERS_BEFORE.exec(before)?.[0].length;
  if (letters) return letters % 4 === 0 ? 4 : 2;
  return EMOJI_BEFORE.exec(before)?.[0].length ?? 0;
}

function boundary(text: string, at: number, direction: "backward" | "forward", unit: string) {
  if (unit === "line") return direction === "backward" ? 0 : text.length;
  const step = direction === "backward" ? -1 : 1;
  const charAt = (index: number) => (direction === "backward" ? text[index - 1] : text[index]);
  let index = at;
  if (unit === "character") {
    const code = text.charCodeAt(direction === "backward" ? at - 1 : at);
    if (Number.isNaN(code)) return at;
    const emoji = emojiAt(text, at, direction);
    if (emoji) return at + step * emoji;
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
