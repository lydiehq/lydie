import {
  childStart,
  emptyLineOf,
  INPUT_RULE,
  safely,
  selectingCharacters,
  Session,
  textChange,
} from "@lydie/plume";
import type { CommandFactory, DecorationSpec, SessionConfig, UndoState } from "@lydie/plume";
import { Fragment, Node as PMNode, Slice } from "prosemirror-model";
import type { ContentMatch, NodeType, Schema } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import * as Y from "yjs";

import { relativeSelection, restoreSelection, toAbsolute } from "./positions";
import { unsupportedIn } from "./unsupported";
import { deleteMapping } from "./y-tiptap/lib/utils/binding/deleteMapping";
import { projectedMappings } from "./y-tiptap/lib/utils/binding/projectedMappings";
import { replaceChangedChildren } from "./y-tiptap/lib/utils/binding/replaceChangedChildren";
import { createNodeFromYElement } from "./y-tiptap/lib/utils/conversion/createNodeFromYElement";
import { marksToAttributes } from "./y-tiptap/lib/utils/conversion/marksToAttributes";
import { preservePrependedTextblock } from "./y-tiptap/lib/utils/reconciliation/preservePrependedTextblock";
import { updateYFragment } from "./y-tiptap/lib/utils/reconciliation/updateYFragment";
import type { RelativeSelection } from "./y-tiptap/types/RelativeSelection";
import type { YType } from "./y-tiptap/types/YType";

// What the binding uses of y-protocols' Awareness, so a host can pass its own.
export type AwarenessLike = {
  clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  getLocalState(): Record<string, unknown> | null;
  setLocalState(state: Record<string, unknown> | null): void;
  setLocalStateField(field: string, value: unknown): void;
  on(event: "change", listener: (changes: AwarenessChanges) => void): void;
  off(event: "change", listener: (changes: AwarenessChanges) => void): void;
};

type AwarenessChanges = { added: number[]; updated: number[]; removed: number[] };

export type CaretUser = { name?: string; color?: string; [key: string]: unknown };

// Another person's selection in ProseMirror positions of the session's current document.
export type RemoteCaret = { clientId: number; user: CaretUser; anchor: number; head: number };

export type BindingOptions = {
  awareness?: AwarenessLike;
  // Published as the awareness field "user", as the web's CollaborationCaret does.
  user?: CaretUser;
  // Block types an undo leaves in place even when it would delete them (y-prosemirror's default).
  protectedNodes?: Set<string>;
  // Reconcile the whole fragment on every change, as y-prosemirror does, instead of only the
  // top-level children that changed. For comparing the two.
  exhaustive?: boolean;
  // Whether the person is editing from the start (`setFocused`). Default true.
  focused?: boolean;
  // With this, shared content the schema has no place for is left out of the session and
  // reported here, where y-prosemirror deletes it for everyone. The session must be read-only
  // (`setEditable(false)`, in this very call) until it is told that the page fits: writing a block
  // back would drop what its node does not hold.
  onFit?: (fit: Fit) => void;
};

// Whether the schema has a place for all the page holds. `reason` says in words what it has none for,
// and is null while updates the page builds on are missing (`updatesMissing`): what does not fit may
// only be waiting for them.
export type Fit = { fits: true } | { fits: false; reason: string | null };

// Yjs applies what it can of an update and keeps the rest until it has what that builds on: items
// whose neighbours, parent or predecessors by the same client it lacks (`pendingStructs`), and
// deletions of items it lacks (`pendingDs`).
export const updatesMissing = ({ store }: Y.Doc) =>
  store.pendingStructs !== null || store.pendingDs !== null;

// y-prosemirror's mapping from Yjs types to nodes, which also finds the type a node came from.
class TwoWayMapping extends Map<YType, PMNode | PMNode[]> {
  readonly types = new WeakMap<PMNode, YType>();

  override set(type: YType, node: PMNode | PMNode[]): this {
    super.set(type, node);
    if (node instanceof PMNode) this.types.set(node, type);
    return this;
  }
}

type CursorJSON = { anchor: unknown; head: unknown };

const bindingKey = new PluginKey("plume-yjs");

// y-prosemirror's `defaultDeleteFilter`.
function keepOnUndo(item: unknown, protectedNodes: Set<string>) {
  return (
    !(item instanceof Y.Item) ||
    !(item.content instanceof Y.ContentType) ||
    !(
      item.content.type instanceof Y.Text ||
      (item.content.type instanceof Y.XmlElement && protectedNodes.has(item.content.type.nodeName))
    ) ||
    item.content.type._length === 0
  );
}

// Binds a Y.XmlFragment to a Plume session the way y-prosemirror's sync, undo and cursor plugins
// bind it to an EditorView, without a view: local transactions reach the fragment through a
// plugin's state `apply`, remote updates arrive as one `session.transact`.
export class YBinding {
  readonly doc: Y.Doc;
  readonly type: Y.XmlFragment;
  readonly mapping = new TwoWayMapping();
  readonly isOMark = new Map();
  readonly undoManager: Y.UndoManager;
  readonly plugin: Plugin;
  readonly commands: { undo: CommandFactory; redo: CommandFactory };
  readonly keymap: Record<string, Command>;
  // For `SessionConfig.undo`: the session runs without prosemirror-history.
  readonly undo: UndoState;

  private session: Session | null = null;
  // The state a transaction is producing, before the session holds it.
  private pending: EditorState | null = null;
  private muted = false;
  private undoDispatch: ((tr: Transaction) => void) | null = null;
  private beforeSelection: RelativeSelection | null = null;
  private previousSelection: RelativeSelection | null = null;
  private initial: PMNode | null = null;
  private initialContentChanged = false;
  private focused = true;
  private published: CursorJSON | null = null;
  private publishedEntry: unknown = null;
  private caretListeners = new Set<() => void>();
  private detach: (() => void)[] = [];
  private readonly awareness: AwarenessLike | undefined;
  private readonly user: CaretUser | undefined;
  private readonly exhaustive: boolean;
  // y-tiptap's conversion reads these three from its metadata, which is this object.
  readonly reportInvalidContent: ((error: Error) => void) | undefined;
  // Two people who begin to type in one empty line leave two texts in it. y-tiptap has the one who wrote the
  // second join them: their caret, and what the others write in it at that moment, are in a text that is gone
  // then, or in the line twice. They stay apart here (`writeSeam`).
  readonly deferTextMerge = () => {};
  readonly fillEmpty: ((type: NodeType, element: Y.XmlElement) => readonly PMNode[]) | undefined;
  // Empty containers shown without a line while updates were missing (`fillerOf`).
  private bare = new Set<Y.XmlElement>();
  private readonly onFit: ((fit: Fit) => void) | undefined;
  private fits = true;
  // Top-level elements found to hold nothing unsupported since they last changed.
  private supported = new WeakSet<object>();
  // What the schema lacks for a top-level element, or null, as of its last change (`misfit`).
  private verdicts = new WeakMap<object, string | null>();

  constructor(fragment: Y.XmlFragment, options: BindingOptions = {}) {
    if (!fragment.doc) throw new Error("The Yjs fragment must belong to a document");
    this.type = fragment;
    this.doc = fragment.doc;
    this.awareness = options.awareness;
    this.user = options.user;
    this.exhaustive = options.exhaustive === true;
    this.focused = options.focused !== false;
    const { onFit } = options;
    this.onFit =
      onFit && ((fit) => void safely("nobody was told whether the page fits", () => onFit(fit)));
    this.reportInvalidContent = options.onFit ? () => this.unfit() : undefined;
    this.fillEmpty = options.onFit
      ? (type, element) => {
          if (updatesMissing(this.doc)) this.bare.add(element);
          return fillerOf(this.doc, type);
        }
      : undefined;
    const protectedNodes = options.protectedNodes ?? new Set(["paragraph"]);
    this.undoManager = new Y.UndoManager(fragment, {
      trackedOrigins: new Set([this]),
      deleteFilter: (item) => keepOnUndo(item, protectedNodes),
      captureTransaction: (transaction) => transaction.meta.get("addToHistory") !== false,
    });
    this.undoManager.on("stack-item-added", ({ stackItem }) => {
      const manager = this.undoManager;
      stackItem.meta.set(
        this,
        manager.undoing || manager.redoing ? this.beforeSelection : this.previousSelection,
      );
    });
    this.plugin = new Plugin({
      key: bindingKey,
      state: {
        init: () => null,
        apply: (tr, value, oldState, newState) => {
          this.applied(tr, oldState, newState);
          return value;
        },
      },
    });
    const history = (direction: "undo" | "redo"): Command => {
      return (_state, dispatch) => {
        const stack =
          direction === "undo" ? this.undoManager.undoStack : this.undoManager.redoStack;
        if (!stack.length || !this.session?.editable) return false;
        if (dispatch) {
          this.undoDispatch = dispatch;
          try {
            this.undoManager[direction]();
          } finally {
            this.undoDispatch = null;
          }
        }
        return true;
      };
    };
    this.commands = { undo: () => history("undo"), redo: () => history("redo") };
    this.keymap = {
      "Mod-z": history("undo"),
      "Mod-Shift-z": history("redo"),
      "Mod-y": history("redo"),
    };
    this.undo = {
      canUndo: () => this.undoManager.undoStack.length > 0,
      canRedo: () => this.undoManager.redoStack.length > 0,
    };
  }

  // The document the fragment holds now, for the session's `doc`. Unchanged blocks of later
  // remote changes are these same node objects.
  initialDoc(schema: Schema): PMNode {
    const content = this.content(schema);
    const { topNodeType } = schema;
    this.initial = topNodeType.createAndFill(null, content) ?? topNodeType.create(null, content);
    this.judge(schema);
    return this.initial;
  }

  attach(session: Session) {
    this.session = session;
    this.doc.on("beforeAllTransactions", this.beforeAllTransactions);
    this.doc.on("afterAllTransactions", this.afterAllTransactions);
    this.type.observeDeep(this.typeChanged);
    if (this.awareness) {
      this.awareness.on("change", this.awarenessChanged);
      if (this.user) this.awareness.setLocalStateField("user", this.user);
    }
    if (session.state.doc !== this.initial) this.rerender(session);
    this.settle();
    // Presence once per intent, and after changes from elsewhere, as y-prosemirror's cursor
    // plugin does once per view update.
    const publish = () => this.publish(session.state);
    this.detach.push(session.afterDispatch(publish), session.subscribe(publish));
    this.publish(session.state);
  }

  // Draws the other people's carets and selections in the session as the decoration group
  // "presence": a "caret" at each head, and a "selection" over each range, with the person in
  // `attrs` (`clientId`, `name`, `color`).
  showCarets(): () => void {
    let shown: DecorationSpec[] = [];
    const show = () => {
      const session = this.session;
      if (!session) return;
      const specs = caretDecorations(this.carets());
      if (sameSpecs(specs, shown)) return;
      shown = specs;
      session.setDecorations("presence", specs);
    };
    show();
    const stop = this.onCarets(show);
    return () => {
      stop();
      if (shown.length) this.session?.setDecorations("presence", []);
    };
  }

  destroy() {
    if (!this.session) return;
    for (const detach of this.detach.splice(0)) detach();
    this.type.unobserveDeep(this.typeChanged);
    this.doc.off("beforeAllTransactions", this.beforeAllTransactions);
    this.doc.off("afterAllTransactions", this.afterAllTransactions);
    if (this.awareness) {
      this.awareness.off("change", this.awarenessChanged);
      this.release();
    }
    this.undoManager.destroy();
    this.session = null;
  }

  // Whether the person is editing this document. A native view says so when its text view gains
  // or loses focus; the web publishes the caret only while the editor has focus.
  setFocused(focused: boolean) {
    this.focused = focused;
    if (!this.session) return;
    if (focused) this.publish(this.session.state);
    else this.release();
  }

  carets(): RemoteCaret[] {
    const awareness = this.awareness;
    const state = this.pending ?? this.session?.state;
    if (!awareness || !state || this.mapping.size === 0) return [];
    const carets: RemoteCaret[] = [];
    const max = Math.max(state.doc.content.size - 1, 0);
    awareness.getStates().forEach((aw, clientId) => {
      const cursor = aw?.cursor as CursorJSON | null | undefined;
      if (clientId === this.doc.clientID || !cursor) return;
      const anchor = this.toAbsolute(cursor.anchor);
      const head = this.toAbsolute(cursor.head);
      if (anchor === null || head === null) return;
      const user = { ...(aw.user as CaretUser | undefined) };
      user.name ??= `User: ${clientId}`;
      carets.push({ clientId, user, anchor: Math.min(anchor, max), head: Math.min(head, max) });
    });
    return carets;
  }

  // Called when `carets()` may have changed: someone moved, or the document changed under them.
  onCarets(listener: () => void): () => void {
    this.caretListeners.add(listener);
    return () => this.caretListeners.delete(listener);
  }

  // Publishing this person's own selection changes nothing `carets()` lists.
  private awarenessChanged = ({ added, updated, removed }: AwarenessChanges) => {
    const own = this.awareness?.clientID;
    const changed = [...added, ...updated, ...removed];
    if (changed.length && changed.every((id) => id === own)) return;
    this.notifyCarets();
  };

  private notifyCarets = () => {
    for (const listener of this.caretListeners) safely("the others' carets", listener);
  };

  private toAbsolute(json: unknown) {
    const state = this.pending ?? this.session!.state;
    // Web editors have told of places that are none, and asking for one throws.
    try {
      return toAbsolute(this, state.doc, Y.createRelativePositionFromJSON(json));
    } catch {
      return null;
    }
  }

  // The top-level Yjs element the top-level node at `index` was made from or written to.
  yTypeAt(doc: PMNode, index: number): Y.XmlElement | null {
    const node = doc.child(index);
    const type = isTwin(doc, node)
      ? doc.childCount === this.type.length && this.type.get(index)
      : this.mapping.types.get(node);
    if (!(type instanceof Y.XmlElement) || this.mapping.get(type) !== node) return null;
    const item = type._item;
    return item && !item.deleted && item.parent === this.type ? type : null;
  }

  // Where in `doc` the node of a top-level element is, or -1.
  indexOf(doc: PMNode, element: Y.XmlElement, node: PMNode): number {
    if (!isTwin(doc, node)) return doc.content.content.indexOf(node);
    return doc.childCount === this.type.length ? this.type.toArray().indexOf(element) : -1;
  }

  private content(schema: Schema) {
    const types = this.type.toArray();
    if (this.onFit) for (const type of types) this.check(type, schema);
    const nodes = types
      .map((type) =>
        type instanceof Y.XmlElement ? createNodeFromYElement(type, schema, this) : null,
      )
      .filter((node) => node !== null);
    const content = Fragment.from(nodes);
    const { topNodeType } = schema;
    if (!this.onFit || !nodes.length || topNodeType.validContent(content)) return content;
    this.unfit();
    return Fragment.from(nodes.filter((node) => topNodeType.contentMatch.matchType(node.type)));
  }

  private check(type: unknown, schema: Schema) {
    if (!(type instanceof Y.XmlElement)) return this.unfit();
    if (this.supported.has(type)) return;
    if (unsupportedIn(type, schema) === null) this.supported.add(type);
    else this.unfit();
  }

  // Before anything can be written: what is wrong is said once the change is over (`judge`).
  private unfit() {
    this.fits = false;
    this.onFit?.({ fits: false, reason: null });
  }

  // Asks again, of a page that did not fit, and says so. Reads the fragment, and changes nothing.
  private judge(schema: Schema) {
    if (this.fits) return;
    const reason = this.misfit(schema);
    this.fits = reason === null;
    this.onFit?.(
      this.fits
        ? { fits: true }
        : { fits: false, reason: updatesMissing(this.doc) ? null : reason },
    );
  }

  private misfit(schema: Schema): string | null {
    const types = this.type.toArray();
    for (const type of types) {
      if (!(type instanceof Y.XmlElement)) return "the page has text outside any block";
      const known = this.verdicts.get(type);
      const reason = known === undefined ? misfitIn(type, schema) : known;
      // What is empty now may only be waiting (`fillerOf`).
      if (!updatesMissing(this.doc)) this.verdicts.set(type, reason);
      if (reason !== null) return reason;
    }
    let match: ContentMatch | null = schema.topNodeType.contentMatch;
    for (const type of types)
      match = match?.matchType(schema.nodes[(type as Y.XmlElement).nodeName]!) ?? null;
    return !types.length || match?.validEnd ? null : "the page's blocks do not fit the schema";
  }

  // After a change, for a page that did not fit. Once it does the session shows all of it.
  private settle() {
    const session = this.session;
    if (!session) return;
    const isWaiting = this.bare.size > 0 && !updatesMissing(this.doc);
    if (this.fits && !isWaiting) return;
    if (isWaiting) this.readAgain();
    const { schema } = session.state;
    if (!this.fits && this.misfit(schema) !== null) return this.judge(schema);
    const isShown = safely("the page was not shown", () => {
      // Read before it can be edited again: what is shown until then may lack what others wrote.
      const tr = replaceChangedChildren(session.state.tr, this.content(schema));
      this.judge(schema);
      this.show(session, tr);
      return true;
    });
    if (!isShown) this.lock();
  }

  private lock() {
    this.fits = false;
    const reason = updatesMissing(this.doc) ? null : "the page could not be shown";
    this.onFit?.({ fits: false, reason });
  }

  // The update that came may have been about another part of the page, and only what changed is read.
  private readAgain() {
    for (const element of this.bare) {
      let type: unknown = element;
      while (type instanceof Y.XmlElement) {
        deleteMapping(this.mapping, type);
        type = type.parent;
      }
    }
    this.bare.clear();
  }

  private rerender(session: Session) {
    this.mapping.clear();
    projectedMappings.delete(this.mapping);
    this.show(
      session,
      replaceChangedChildren(session.state.tr, this.content(session.state.schema)),
    );
  }

  private show(session: Session, tr: Transaction) {
    if (!tr.docChanged) return;
    this.muted = true;
    try {
      session.transact(tr.setMeta(bindingKey, { remote: true }).setMeta("addToHistory", false));
    } finally {
      this.muted = false;
    }
  }

  // Each conversion walks the fragment from its start, which a phone without a JIT feels on a
  // long document, so the binding's own writes (which nothing restores) skip it.
  private beforeAllTransactions = () => {
    const state = this.pending ?? this.session?.state;
    if (this.beforeSelection === null && !this.muted && state) {
      this.beforeSelection =
        safely("the caret's place is not known", () => this.relativeSelection(state)) ?? null;
    }
  };

  // Also when nothing here changed: the update that was missing may have come.
  private afterAllTransactions = () => {
    this.beforeSelection = null;
    safely("whether the page fits is not known", () => this.settle());
  };

  private applied(tr: Transaction, oldState: EditorState, newState: EditorState) {
    // A read-only session changes only by what came from the fragment, and so does one of a page that is not shown.
    if (!this.session?.editable || !this.fits) return;
    this.pending = newState;
    try {
      if (tr.docChanged && !tr.getMeta(bindingKey)) {
        // An input rule is its own undo step, as TipTap's Collaboration extension makes it.
        if (tr.getMeta(INPUT_RULE)) this.undoManager.stopCapturing();
        this.previousSelection = this.startsUndoStep() ? this.relativeSelection(oldState) : null;
        this.write(tr, newState);
      }
    } finally {
      this.pending = null;
    }
  }

  // y-prosemirror's sync plugin view update and `_prosemirrorChanged`, for one transaction.
  private write(tr: Transaction, state: EditorState) {
    // The schema's placeholder document is not written before shared content arrives. Once there is
    // some, this page showed it, and an empty one is what the person made of it: y-prosemirror
    // skips that too, and the page is back the next time.
    if (!this.initialContentChanged && this.type.length === 0) {
      const empty = state.doc.type.createAndFill();
      if (empty && state.doc.content.findDiffStart(empty.content) === null) return;
    }
    this.initialContentChanged = true;
    const addToHistory = tr.getMeta("addToHistory") !== false;
    if (!addToHistory) this.undoManager.stopCapturing();
    this.muted = true;
    try {
      const only = this.exhaustive ? null : this.onlyChanged(tr.before, state.doc);
      this.doc.transact((ytr) => {
        ytr.meta.set("addToHistory", addToHistory);
        const isWritten = safely("what was typed is written again", () => {
          if (preservePrependedTextblock(this.type, state.doc, [tr], this)) return true;
          if (only) {
            // What updateYFragment ends in when one child changed in place, without its passes
            // over every child.
            this.mapping.set(this.type, state.doc);
            updateYFragment(this.doc, only.type, only.node, this);
          } else {
            updateYFragment(this.doc, this.type, state.doc, this);
          }
          return true;
        });
        if (isWritten) return;
        // It notes that a block is written before it is. Without its notes it compares the whole page.
        this.mapping.clear();
        projectedMappings.delete(this.mapping);
        const isWrittenNow = safely("what was typed is not written", () => {
          updateYFragment(this.doc, this.type, state.doc, this);
          return true;
        });
        if (!isWrittenNow) this.mapping.clear();
      }, this);
    } finally {
      this.muted = false;
    }
  }

  // A line that has two texts side by side, each letter in the text it is in: updateYFragment makes one of
  // them, also of a line that did not change, which takes away what someone else is writing in the other. Text
  // on the seam belongs to the one before it. False for any other line, and where more than text changed.
  readonly writeSeam = (line: Y.XmlElement, before: PMNode | undefined, after: PMNode): boolean => {
    const children = line.toArray();
    const isSeam = (child: unknown, index: number) =>
      child instanceof Y.XmlText && children[index + 1] instanceof Y.XmlText;
    if (!before || !children.some(isSeam)) return false;
    if (before === after || before.content.eq(after.content)) return true;
    const change = textChange(before, after);
    if (!change) return false;
    const { from, to, text } = change;
    const runs: { type: Y.XmlText; from: number; to: number }[] = [];
    let end = 0;
    for (const child of children) {
      const start = end;
      if (child instanceof Y.XmlText)
        runs.push({ type: child, from: start, to: (end += child.length) });
      else {
        const node = this.mapping.get(child as Y.XmlElement);
        end += node instanceof PMNode ? node.nodeSize : 1;
      }
    }
    const into = runs.find((run) => run.from <= from && from <= run.to);
    if (end !== before.content.size || !into) return false;
    for (const run of runs) {
      const [start, stop] = [Math.max(from, run.from), Math.min(to, run.to)];
      if (stop > start) run.type.delete(start - run.from, stop - start);
    }
    let at = from - into.from;
    for (const node of text) {
      into.type.insert(at, node.text!, marksToAttributes(node.marks, this));
      at += node.nodeSize;
    }
    for (const run of runs) this.mapping.delete(run.type);
    return true;
  };

  // The one top-level child a change replaced with a node of its own type, and its Yjs element.
  private onlyChanged(before: PMNode, after: PMNode): { type: Y.XmlElement; node: PMNode } | null {
    const old = before.content.content;
    const now = after.content.content;
    if (old.length !== now.length) return null;
    let start = 0;
    while (start < old.length && old[start] === now[start]) start++;
    let end = old.length - 1;
    while (end > start && old[end] === now[end]) end--;
    if (start !== end) return null;
    const node = now[start]!;
    const type = node.type === old[start]!.type ? this.yTypeAt(before, start) : null;
    return type ? { type, node } : null;
  }

  // The top-level elements a Yjs transaction changed inside, or null when it changed the
  // fragment's own children (or anything not an element).
  private changedElements(events: Y.YEvent<Y.XmlFragment>[]): Y.XmlElement[] | null {
    const found = new Set<Y.XmlElement>();
    for (const event of events) {
      let target = event.target as Y.AbstractType<unknown>;
      if (target === this.type) return null;
      while (target._item && target._item.parent !== this.type) {
        target = target._item.parent as Y.AbstractType<unknown>;
      }
      if (!(target instanceof Y.XmlElement) || !target._item || target._item.deleted) return null;
      found.add(target);
    }
    return [...found];
  }

  // The nodes of the elements that changed, each in place of the one it was: every other
  // top-level node stays the same object, as `replaceChangedChildren` keeps them.
  private replaceElements(
    tr: Transaction,
    elements: readonly Y.XmlElement[],
    before: readonly PMNode[],
  ): boolean {
    const { schema } = tr.doc.type;
    const changes: { index: number; old: PMNode; node: PMNode; element: Y.XmlElement }[] = [];
    for (let at = 0; at < elements.length; at++) {
      const element = elements[at]!;
      const index = this.indexOf(tr.doc, element, before[at]!);
      const node = createNodeFromYElement(element, schema, this);
      if (index < 0 || !node) return false;
      if (node !== before[at]) changes.push({ index, old: before[at]!, node, element });
    }
    changes.sort((a, b) => b.index - a.index);
    for (const { index, old, node, element } of changes) {
      const pos = childStart(tr.doc.content, index);
      if (!node.sameMarkup(old) || node.isLeaf) {
        tr.replaceWith(pos, pos + old.nodeSize, node);
        continue;
      }
      // Replacing the content, not the node, keeps ProseMirror from rebuilding the top level
      // (and its index). The document then holds a copy of the node: the mapping follows it.
      tr.replace(pos + 1, pos + old.nodeSize - 1, new Slice(node.content, 0, 0));
      const held = tr.doc.child(index);
      this.mapping.set(element, held);
      projectedMappings.get(this.mapping)?.set(element, held);
    }
    return true;
  }

  // Whether the UndoManager will open a new step for the next change rather than merge it into
  // the last one (its rule, with a margin for the time the write takes). Only a new step keeps
  // the selection to restore.
  private startsUndoStep() {
    const manager = this.undoManager;
    return (
      manager.lastChange === 0 ||
      Date.now() - manager.lastChange >= manager.captureTimeout - 50 ||
      manager.undoStack.length === 0
    );
  }

  private relativeSelection(state: EditorState): RelativeSelection {
    return relativeSelection(this, state);
  }

  // An error costs the caret its place: the page is read once more, from its start.
  private typeChanged = (events: Y.YEvent<Y.XmlFragment>[], transaction: Y.Transaction) => {
    const session = this.session;
    if (this.muted || !session || events.length === 0) return;
    const isShown = safely("a change from elsewhere, shown again from the page", () => {
      this.showChange(session, events, transaction);
      return true;
    });
    if (!isShown) {
      // What was found of its blocks may be from before the change.
      this.supported = new WeakSet();
      this.verdicts = new WeakMap();
      safely("the page was not shown", () => this.rerender(session));
    }
    // What is shown is behind the page then, and writing it would take the others' changes back.
    const isInStep = isShown || safely("the page cannot be read", () => this.isInStep(session));
    if (!isInStep) this.lock();
    this.notifyCarets();
  };

  private isInStep({ state }: Session) {
    return state.doc.content.eq(this.content(state.schema));
  }

  // y-prosemirror's `_typeChanged`.
  private showChange(
    session: Session,
    events: Y.YEvent<Y.XmlFragment>[],
    transaction: Y.Transaction,
  ) {
    const undoing = transaction.origin instanceof Y.UndoManager;
    const undoSelection: RelativeSelection | undefined = undoing
      ? (transaction.origin as Y.UndoManager).currStackItem?.meta.get(this)
      : undefined;
    const selection = undoSelection ?? this.beforeSelection;
    const state = session.state;
    // Historical absolute positions belong to the saved document.
    const oldDoc = undoSelection ? undefined : state.doc;
    const elements = this.exhaustive ? null : this.changedElements(events);
    const before = elements?.map((element) => this.mapping.get(element));

    Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
      if (struct instanceof Y.Item && struct.content instanceof Y.ContentType) {
        deleteMapping(this.mapping, struct.content.type);
      }
    });
    transaction.changed.forEach((_, type) => deleteMapping(this.mapping, type));
    transaction.changedParentTypes.forEach((_, type) => {
      deleteMapping(this.mapping, type);
      this.supported.delete(type);
      this.verdicts.delete(type);
    });

    if (this.onFit) {
      for (const element of elements ?? []) this.check(element, state.schema);
    }
    let tr = state.tr.setMeta("addToHistory", false);
    const nodes = before?.every((node) => node instanceof PMNode) ? (before as PMNode[]) : null;
    if (!elements || !nodes || !this.replaceElements(tr, elements, nodes)) {
      tr = replaceChangedChildren(
        state.tr.setMeta("addToHistory", false),
        this.content(state.schema),
      );
    }
    restoreSelection(tr, selection, this, oldDoc);
    selectingCharacters(tr);
    tr.setMeta(bindingKey, { remote: true });
    this.muted = true;
    try {
      if (this.undoDispatch) this.undoDispatch(tr);
      else session.transact(tr);
    } finally {
      this.muted = false;
    }
  }

  // y-prosemirror's cursor plugin: the selection as relative positions in the field "cursor",
  // and the latest selection per root field in "lastSelection".
  private publish(state: EditorState) {
    const awareness = this.awareness;
    if (!awareness || !this.focused) return;
    const current = awareness.getLocalState();
    if (current === null) return;
    const selection = this.relativeSelection(state);
    const { anchor, head } = selection;
    const cursor = current.cursor as CursorJSON | null | undefined;
    if (cursor && cursor === this.published && sameSelection(cursor, { anchor, head })) return;
    this.published = { anchor, head };
    this.writeCursor(current, this.published, true, this.published);
  }

  private release() {
    const awareness = this.awareness;
    const current = awareness?.getLocalState();
    if (!awareness || !current || this.published === null) return;
    const cursor = current.cursor;
    const field = this.field();
    const ownsCursor = cursor === this.published;
    const lastSelection = current.lastSelection as Record<string, unknown> | undefined;
    const ownsEntry = field !== undefined && lastSelection?.[field] === this.publishedEntry;
    if (ownsEntry) this.writeCursor(current, this.published, false, ownsCursor ? null : cursor);
    else if (ownsCursor) awareness.setLocalStateField("cursor", null);
    this.published = null;
    this.publishedEntry = null;
  }

  private field() {
    return this.type._item === null ? Y.findRootTypeKey(this.type) : undefined;
  }

  private writeCursor(
    current: Record<string, unknown>,
    selection: CursorJSON,
    focused: boolean,
    cursor: unknown,
  ) {
    const awareness = this.awareness!;
    const field = this.field();
    if (field === undefined) {
      if (cursor !== current.cursor) awareness.setLocalStateField("cursor", cursor);
      return;
    }
    this.publishedEntry = { ...selection, time: Date.now(), focused };
    awareness.setLocalState({
      ...current,
      cursor,
      lastSelection: {
        ...(current.lastSelection as Record<string, unknown> | undefined),
        [field]: this.publishedEntry,
      },
    });
  }
}

// Not while updates are missing: its line may be among them.
const fillerOf = (doc: Y.Doc, type: NodeType) => (updatesMissing(doc) ? [] : emptyLineOf(type));

// Whether two top-level blocks are one node object, as a block and its duplicate are until one changes.
function isTwin({ content }: PMNode, node: PMNode) {
  return content.content.indexOf(node) !== content.content.lastIndexOf(node);
}

// `unsupportedIn`, or what the conversion says of the rest.
function misfitIn(element: Y.XmlElement, schema: Schema): string | null {
  let reason = unsupportedIn(element, schema);
  if (reason !== null) return reason;
  createNodeFromYElement(element, schema, {
    mapping: new Map(),
    isOMark: new Map(),
    reportInvalidContent: (error) => (reason ??= error.message),
    deferTextMerge: () => {},
    fillEmpty: (type) => fillerOf(element.doc!, type),
  });
  return reason;
}

function sameSelection(a: CursorJSON, b: CursorJSON) {
  return (
    Y.compareRelativePositions(
      Y.createRelativePositionFromJSON(a.anchor),
      Y.createRelativePositionFromJSON(b.anchor),
    ) &&
    Y.compareRelativePositions(
      Y.createRelativePositionFromJSON(a.head),
      Y.createRelativePositionFromJSON(b.head),
    )
  );
}

function caretDecorations(carets: readonly RemoteCaret[]): DecorationSpec[] {
  const specs: DecorationSpec[] = [];
  for (const { clientId, user, anchor, head } of carets) {
    const attrs = { clientId, name: user.name, color: user.color };
    if (anchor !== head) {
      specs.push({
        id: `${clientId}:selection`,
        type: "selection",
        from: Math.min(anchor, head),
        to: Math.max(anchor, head),
        attrs,
      });
    }
    specs.push({ id: String(clientId), type: "caret", from: head, to: head, attrs });
  }
  return specs;
}

function sameSpecs(a: readonly DecorationSpec[], b: readonly DecorationSpec[]) {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

export type CollaborativeSessionConfig = Omit<SessionConfig, "doc" | "history" | "undo">;

export type CollaborateOptions = BindingOptions & {
  // Draw the other people's carets in the session (`YBinding.showCarets`).
  carets?: boolean;
};

// A session over the fragment: its document, the binding's plugin, and undo and redo from the
// Y.UndoManager in place of prosemirror-history.
export function collaborate(
  config: CollaborativeSessionConfig,
  fragment: Y.XmlFragment,
  options: CollaborateOptions = {},
) {
  const binding = new YBinding(fragment, options);
  const session = new Session({
    ...config,
    doc: binding.initialDoc(config.schema),
    history: false,
    undo: binding.undo,
    plugins: [...(config.plugins ?? []), binding.plugin],
    commands: { ...config.commands, ...binding.commands },
    keymap: { ...config.keymap, ...binding.keymap },
  });
  binding.attach(session);
  if (options.carets) binding.showCarets();
  return { session, binding };
}
