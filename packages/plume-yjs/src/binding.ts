import {
  changeBetween,
  childStart,
  emptyLineOf,
  INPUT_RULE,
  REREAD,
  safely,
  selectingCharacters,
  Session,
  textChange,
} from "@lydie/plume";
import type { CommandFactory, DecorationSpec, SessionConfig, UndoState } from "@lydie/plume";
import { Fragment, Node as PMNode, Slice } from "prosemirror-model";
import type { ContentMatch, NodeType, Schema } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import type { Command, EditorState, Selection, Transaction } from "prosemirror-state";
import * as Y from "yjs";

import { keepBlocks, LateLetters } from "./kept-blocks";
import {
  elementAt,
  keepToText,
  placeIn,
  relativeSelection,
  restoreHeld,
  restoreSelection,
  toAbsolute,
} from "./positions";
import type { RelativeSelection } from "./positions";
import { sinceBefore, treeOf } from "./tree";
import type { Since } from "./tree";
import { unsupportedIn } from "./unsupported";
import { deleteMapping } from "./y-tiptap/lib/utils/binding/deleteMapping";
import { projectedMappings } from "./y-tiptap/lib/utils/binding/projectedMappings";
import { replaceChangedChildren } from "./y-tiptap/lib/utils/binding/replaceChangedChildren";
import { createNodeFromYElement } from "./y-tiptap/lib/utils/conversion/createNodeFromYElement";
import { marksToAttributes } from "./y-tiptap/lib/utils/conversion/marksToAttributes";
import { deleteYChildren } from "./y-tiptap/lib/utils/reconciliation/deleteYChildren";
import { insertPChildren } from "./y-tiptap/lib/utils/reconciliation/insertPChildren";
import { preservePrependedTextblock } from "./y-tiptap/lib/utils/reconciliation/preservePrependedTextblock";
import { updateMatchingYChild } from "./y-tiptap/lib/utils/reconciliation/updateMatchingYChild";
import { updateYFragment } from "./y-tiptap/lib/utils/reconciliation/updateYFragment";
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
  private readonly late: LateLetters;

  private session: Session | null = null;
  // The state a transaction is producing, before the session holds it.
  private pending: EditorState | null = null;
  private muted = false;
  private undoDispatch: ((tr: Transaction) => void) | null = null;
  private beforeSelection: RelativeSelection | null = null;
  private previousSelection: RelativeSelection | null = null;
  private since: Since | undefined;
  // What an undo under way selects.
  private undoneSelection: RelativeSelection | null = null;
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
  // Elements found to hold nothing unsupported since they last changed.
  private supported = new WeakSet<object>();
  // What the schema lacks for a top-level element, or null, as of its last change (`misfit`).
  private verdicts = new WeakMap<object, string | null>();

  constructor(fragment: Y.XmlFragment, options: BindingOptions = {}) {
    if (!fragment.doc) throw new Error("The Yjs fragment must belong to a document");
    this.type = fragment;
    this.doc = fragment.doc;
    this.late = new LateLetters(
      this.doc,
      fragment,
      (run) => void safely("what came late is not carried over", run),
    );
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
    this.detach.push(this.late.listen());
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
    const show = () => {
      const session = this.session;
      if (!session) return;
      const specs = caretDecorations(this.carets());
      // Where they are now: a change may have moved them otherwise than the people.
      if (sameSpecs(specs, session.decorations.get("presence") ?? [])) return;
      session.setDecorations("presence", specs);
    };
    show();
    const stop = this.onCarets(show);
    return () => {
      stop();
      if (this.session?.decorations.has("presence")) this.session.setDecorations("presence", []);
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
    if (unsupportedIn(type, schema, this.supported) !== null) this.unfit();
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
  private settle(selection: RelativeSelection | null = null) {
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
      this.show(session, tr, selection);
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

  private rerender(session: Session, selection: RelativeSelection | null = null) {
    this.mapping.clear();
    projectedMappings.delete(this.mapping);
    this.show(
      session,
      replaceChangedChildren(session.state.tr, this.content(session.state.schema)),
      selection,
    );
  }

  // The whole page once more. A caret goes where the change takes it.
  private show(session: Session, tr: Transaction, selection: RelativeSelection | null) {
    if (!tr.docChanged) return;
    if (!restoreHeld(tr, selection, this)) keepToText(tr, selection);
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
    const selection = this.undoneSelection ?? this.beforeSelection;
    this.beforeSelection = null;
    this.undoneSelection = null;
    this.since = undefined;
    safely("whether the page fits is not known", () => this.settle(selection));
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
        this.write(tr, newState, oldState.selection);
      }
    } finally {
      this.pending = null;
    }
  }

  // y-prosemirror's sync plugin view update and `_prosemirrorChanged`, for one transaction.
  private write(tr: Transaction, state: EditorState, selection: Selection) {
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
      const changed = this.exhaustive ? null : this.changedIn(tr.before, state.doc);
      this.doc.transact((ytr) => {
        ytr.meta.set("addToHistory", addToHistory);
        const isWritten = safely("what was typed is written again", () => {
          this.writeChange(tr, state, changed, selection);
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

  private writeChange(
    tr: Transaction,
    state: EditorState,
    changed: Changed | null,
    selection: Selection,
  ) {
    const isLine = changed?.old.isTextblock && !changed.instead;
    if (!isLine && this.keepBlocks(tr, state.doc, selection)) return;
    if (preservePrependedTextblock(this.type, state.doc, [tr], this)) return;
    if (!changed) {
      updateYFragment(this.doc, this.type, state.doc, this);
      if (!this.exhaustive) this.follow(this.type, tr.before, state.doc);
      return;
    }
    // What updateYFragment ends in, without its passes over the children of all that the change is in.
    this.mapping.set(this.type, state.doc);
    const { around, type, old, node, instead } = changed;
    for (const outer of around) this.mapping.set(outer.type, outer.node);
    if (!instead) {
      updateYFragment(this.doc, type as Y.XmlElement, node, this);
      this.follow(type, old, node);
      return;
    }
    this.replaceSome(changed, instead);
    instead.elements.forEach((element, index) => {
      const now = instead.nodes[index];
      if (element.nodeName === now?.type.name)
        this.follow(element, old.child(instead.start + index), now);
    });
  }

  // What the blocks of the page are after a change that moved, joined, split or took away some; what they say is left
  // to updateYFragment. False where only words changed.
  private keepBlocks(tr: Transaction, after: PMNode, selection: Selection): boolean {
    const change = { before: tr.before, after, mapping: tr.mapping, selection };
    const kept = keepBlocks(this.type, change, (type) => deleteMapping(this.mapping, type));
    if (!kept) return false;
    if (this.exhaustive) {
      for (const { element } of kept.around) this.mapping.delete(element);
      updateYFragment(this.doc, this.type, after, this);
      this.follow(this.type, tr.before, after);
      this.late.note(kept.lost, change);
      return true;
    }
    this.mapping.set(this.type, after);
    for (const { element, node } of kept.around) this.mapping.set(element, node);
    for (const { element, node } of kept.changed) updateYFragment(this.doc, element, node, this);
    for (const { element, old, node } of kept.changed) this.follow(element, old, node);
    this.late.note(kept.lost, change);
    return true;
  }

  // A line that has two texts side by side, each letter in the text it is in: updateYFragment makes one of
  // them, also of a line that did not change, which takes away what someone else is writing in the other. Text
  // on the seam belongs to the one before it. False for any other line, and where more than text changed.
  readonly writeSeam = (line: Y.XmlElement, before: PMNode | undefined, after: PMNode): boolean => {
    const children = line.toArray();
    if (!before || !hasSeam(children)) return false;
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
    const gone = before.slice(from, to).content.content;
    const letters = (nodes: readonly PMNode[]) => nodes.map((node) => node.text).join("");
    if (letters(gone) === letters(text)) {
      // Only marks changed. Letters written again would be others' letters deleted.
      const names = gone.flatMap(({ marks }) => Object.keys(marksToAttributes(marks, this)));
      const none = Object.fromEntries(names.map((name) => [name, null]));
      let start = from;
      for (const node of text) {
        const stop = start + node.nodeSize;
        const marks = { ...none, ...marksToAttributes(node.marks, this) };
        for (const run of runs) {
          const [first, last] = [Math.max(start, run.from), Math.min(stop, run.to)];
          if (last > first) run.type.format(first - run.from, last - first, marks);
        }
        start = stop;
      }
      for (const run of runs) this.mapping.delete(run.type);
      return true;
    }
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

  // The innermost node that holds all a change did, each node around it being as it was but for
  // that one child; null where only y-prosemirror's passes over the whole fragment will do.
  private changedIn(before: PMNode, after: PMNode): Changed | null {
    const around: Changed["around"] = [];
    let type: Y.XmlFragment = this.type;
    let [old, node] = [before, after];
    for (;;) {
      const elementOf = (index: number) =>
        type instanceof Y.XmlElement
          ? elementAt(this, type, old, index)
          : this.yTypeAt(before, index);
      const range = old.isTextblock ? null : differing(old, node);
      if (range) {
        const { start, oldEnd, newEnd } = range;
        const isOne = oldEnd === start + 1 && newEnd === start + 1;
        const [was, is] = [old.maybeChild(start), node.maybeChild(start)];
        const element = isOne && was!.type === is!.type ? elementOf(start) : null;
        if (element) {
          if (type instanceof Y.XmlElement) around.push({ type, node });
          [type, old, node] = [element, was!, is!];
          if (was!.sameMarkup(is!)) continue;
        } else {
          const instead = this.instead(range, old, node, elementOf);
          if (instead) {
            if (type instanceof Y.XmlElement) around.push({ type, node });
            return { around, type, old, node, instead };
          }
        }
      }
      return type instanceof Y.XmlElement ? { around, type, old, node } : null;
    }
  }

  // The elements of the children that others took the place of, when updateYFragment pairs those
  // children, and no others, in order: it does where what stands around them stays and has moved.
  private instead(
    { start, oldEnd, newEnd }: Range,
    old: PMNode,
    node: PMNode,
    elementOf: (index: number) => Y.XmlElement | null,
  ): Instead | null {
    const kept = old.childCount - (oldEnd - start);
    const isRemoval = newEnd === start && kept > 0;
    if (oldEnd === newEnd || (!isRemoval && (oldEnd === old.childCount || kept < 2))) return null;
    // Few enough to look at each.
    if (oldEnd - start > 64) return null;
    const elements: Y.XmlElement[] = [];
    for (let index = start; index < oldEnd; index++) {
      const element = elementOf(index);
      if (!element || placeIn(node, old.child(index)) >= 0) return null;
      if (node.content.content.includes(old.child(index))) return null;
      elements.push(element);
    }
    return (oldEnd === old.childCount || elementOf(oldEnd)) && (start === 0 || elementOf(start - 1))
      ? { start, elements, nodes: node.content.content.slice(start, newEnd) }
      : null;
  }

  // Has the mapping hold the page's own nodes. y-tiptap leaves the old ones in it below a node that has
  // new objects that say the same, and only its passes over everything ever put that right.
  private follow(type: Y.XmlFragment, old: PMNode | null, node: PMNode) {
    this.mapping.set(type, node);
    const range = node.isTextblock || node.isLeaf ? null : old ? differing(old, node) : ALL;
    if (!range) return;
    const children = type.toArray();
    if (children.length !== node.childCount) return;
    for (let index = range.start; index < Math.min(range.newEnd, node.childCount); index++) {
      const [element, child] = [children[index], node.child(index)];
      if (!(element instanceof Y.XmlElement) || element.nodeName !== child.type.name) continue;
      const was = index < range.oldEnd ? (old?.maybeChild(index) ?? null) : null;
      if (was !== child) this.follow(element, was, child);
    }
  }

  // y-tiptap's `reconcileUnanchoredChildren`.
  private replaceSome({ type }: Changed, { start, elements, nodes }: Instead) {
    const put = (index: number, some: PMNode[]) =>
      insertPChildren(type, index, some, 0, some.length, this);
    const paired = Math.min(elements.length, nodes.length);
    for (let index = 0; index < paired; index++) {
      const node = nodes[index]!;
      if (updateMatchingYChild(this.doc, elements[index]!, node, this, updateYFragment)) continue;
      deleteYChildren(type, start + index, 1, this);
      put(start + index, [node]);
    }
    deleteYChildren(type, start + paired, elements.length - paired, this);
    put(start + paired, nodes.slice(paired));
  }

  // The innermost elements a Yjs transaction changed, with what each is in, or null when it changed the
  // fragment's own children (or anything not an element).
  private changedElements(events: Y.YEvent<Y.XmlFragment>[], doc: PMNode): Place[] | null {
    const found = new Map<Y.XmlElement, Y.XmlElement[]>();
    for (const event of events) {
      const path: Y.XmlElement[] = [];
      let target = event.target as Y.AbstractType<unknown>;
      while (target !== this.type) {
        if (!target._item || target._item.deleted) return null;
        if (target instanceof Y.XmlElement) path.unshift(target);
        else if (path.length) return null;
        target = target._item.parent as Y.AbstractType<unknown>;
      }
      if (!path.length) return null;
      found.set(path.at(-1)!, path);
    }
    const places: Place[] = [];
    for (const path of found.values()) {
      // With what it is in, when that has changed too.
      const last = path.findIndex((element) => found.has(element));
      if (last < path.length - 1) continue;
      places.push(this.placeOf(path, doc));
    }
    // One that is read again from further out may have others in it.
    const isRead = (place: Place) => (other: Place) =>
      other !== place &&
      place.steps.slice(0, -1).some(({ element }) => element === other.steps.at(-1)?.element);
    const outermost = places.filter((place) => !places.some(isRead(place)));
    const lasts = outermost.map(({ steps }) => steps.at(-1)?.element);
    return outermost.filter((_, index) => lasts.indexOf(lasts[index]) === index);
  }

  // Down to the last element that the mapping and the page agree on.
  private placeOf(path: readonly Y.XmlElement[], doc: PMNode): Place {
    const steps: Place["steps"] = [];
    let parent = doc;
    for (const element of path) {
      const node = this.mapping.get(element);
      if (!(node instanceof PMNode)) break;
      const index = steps.length ? placeIn(parent, node) : this.indexOf(doc, element, node);
      if (index < 0) break;
      const isProjected = projectedMappings.get(this.mapping)?.get(element) === node;
      steps.push({ element, node, index, isProjected });
      parent = node;
    }
    return { top: path[0]!, steps };
  }

  // The nodes of the elements that changed, each in place of the one it was: every other
  // node stays the same object, as `replaceChangedChildren` keeps them.
  private replaceElements(tr: Transaction, places: readonly Place[]): boolean {
    const { schema } = tr.doc.type;
    const changes: { pos: number; old: PMNode; node: PMNode; element: Y.XmlElement }[] = [];
    for (const { steps } of places) {
      const last = steps.at(-1);
      const node = last && createNodeFromYElement(last.element, schema, this);
      if (!last || !node) return false;
      let pos = 0;
      let parent = tr.doc;
      for (const step of steps) {
        pos += childStart(parent.content, step.index) + (step === last ? 0 : 1);
        parent = step.node;
      }
      changes.push({ pos, old: last.node, node, element: last.element });
    }
    changes.sort((a, b) => b.pos - a.pos);
    const inside = new Set<Y.XmlElement>();
    for (const { pos, old, node, element } of changes) {
      if (node === old) continue;
      if (!node.sameMarkup(old) || node.isLeaf) {
        tr.replaceWith(pos, pos + old.nodeSize, node);
        continue;
      }
      // Replacing the content, not the node, keeps ProseMirror from rebuilding the top level
      // (and its index). The document then holds a copy of the node: the mapping follows it.
      tr.replace(pos + 1, pos + old.nodeSize - 1, new Slice(node.content, 0, 0));
      inside.add(element);
    }
    for (const { steps } of places) {
      let parent = tr.doc;
      for (const { element, index, isProjected } of steps) {
        const node = parent.child(index);
        const isLast = element === steps.at(-1)!.element;
        parent = node;
        if (isLast && !inside.has(element)) continue;
        this.mapping.set(element, node);
        if (isLast || isProjected) projectedMappings.get(this.mapping)?.set(element, node);
      }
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
      const selection = this.undoneSelection ?? this.beforeSelection;
      safely("the page was not shown", () => this.rerender(session, selection));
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
    this.undoneSelection = undoSelection ?? null;
    const selection = undoSelection ?? this.beforeSelection;
    const state = session.state;
    // Historical absolute positions belong to the saved document.
    this.since = sinceBefore(this.since, transaction);
    const since = undoSelection ? undefined : this.since;
    const found = this.exhaustive ? null : this.changedElements(events, state.doc);
    // One that has no place in the page is left out of it: then all of it is read again.
    const places = found?.every(({ steps }) => steps.length > 0) ? found : null;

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

    if (this.onFit) for (const { top } of found ?? []) this.check(top, state.schema);
    let tr = state.tr.setMeta("addToHistory", false);
    if (!places || !this.replaceElements(tr, places)) {
      tr = replaceChangedChildren(
        state.tr.setMeta("addToHistory", false),
        this.content(state.schema),
      );
    }
    restoreSelection(tr, selection, this, since);
    selectingCharacters(tr);
    tr.setMeta(bindingKey, { remote: true }).setMeta(REREAD, true);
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

// Children `start` to `oldEnd` gave way to `start` to `newEnd`.
type Range = { start: number; oldEnd: number; newEnd: number };
type Instead = { start: number; elements: Y.XmlElement[]; nodes: PMNode[] };
type Changed = {
  // What the change is in, with the nodes they are now, but for an element all of which is to be written.
  around: { type: Y.XmlElement; node: PMNode }[];
  type: Y.XmlFragment;
  old: PMNode;
  node: PMNode;
  // Set when some of its children gave way to others.
  instead?: Instead;
};

// An element in the page, with all it is in, the outermost first, as they were before a change.
type Place = {
  top: Y.XmlElement;
  steps: { element: Y.XmlElement; node: PMNode; index: number; isProjected: boolean }[];
};

const ALL: Range = { start: 0, oldEnd: 0, newEnd: Infinity };

function differing({ content: before }: PMNode, { content: after }: PMNode): Range | null {
  const [old, now] = [before.content, after.content];
  const known = changeBetween(before, after);
  let { start, oldEnd, newEnd } = known ?? { start: 0, oldEnd: old.length, newEnd: now.length };
  while (start < oldEnd && start < newEnd && old[start] === now[start]) start++;
  while (oldEnd > start && newEnd > start && old[oldEnd - 1] === now[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return start === oldEnd && start === newEnd ? null : { start, oldEnd, newEnd };
}

// Whether two texts are side by side in a line.
function hasSeam(children: readonly unknown[]): boolean {
  return children.some(
    (child, index) => child instanceof Y.XmlText && children[index + 1] instanceof Y.XmlText,
  );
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
