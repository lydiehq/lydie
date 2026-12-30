// Nothing is ever deleted from a shared page to make it fit: the rule of the phone's binding
// (packages/plume-yjs/AGENTS.md), for y-tiptap's. With `onInvalidContent` y-tiptap leaves out what it cannot
// place, keeps it in the document and stops editing until the page fits. Here is what it does not cover.
import {
  betweenCharacters,
  caretNear,
  caretWhereLineWas,
  emptyLineOf,
  holdSelection,
  lineAt,
  safely,
  saysAnothers,
  selectHeld,
  textChange,
} from "@lydie/plume";
import type { Held, Tree } from "@lydie/plume";
import type { Fragment, Node, Schema } from "@tiptap/pm/model";
import { Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import type { ProsemirrorBinding } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { keepBlocks, LateLetters } from "./kept-blocks";

// Whether the editor can show all the page holds. It cannot be edited while it does not. `reason` is null while
// updates the page builds on are missing, which may put it right.
export type Fit = { fits: true } | { fits: false; reason: string | null };

type Values = Record<string, unknown>;

// What y-tiptap's binding has and does not declare.
type Own =
  | "type"
  | "deferTextMerge"
  | "_prosemirrorChanged"
  | "_observeFunction"
  | "_invalidContentError"
  | "beforeAllTransactions"
  | "mux";
type Binding = Omit<ProsemirrorBinding, Own> & {
  type: Pick<Y.XmlFragment, "length" | "toArray">;
  hasSharedContent: boolean;
  createDocumentContent(): Fragment;
  deferTextMerge?: (text: Y.XmlText) => void;
  _prosemirrorChanged(doc: Node, changes?: readonly Transaction[]): void;
  _observeFunction: (events: Y.YEvent<Y.XmlFragment>[], transaction: Y.Transaction) => void;
  _invalidContentError: Error | null;
  beforeAllTransactions: () => void;
  mux: (run: () => void, otherwise?: () => void) => void;
};

const updatesMissing = ({ store }: Y.Doc) =>
  store.pendingStructs !== null || store.pendingDs !== null;

const unknownIn = (values: Values, known: Values | undefined) =>
  Object.keys(values).find(
    (name) => values[name] != null && !(known && Object.hasOwn(known, name)),
  );

// What y-tiptap would pass over in silence and drop with the next change to the block: an attribute the schema
// does not have. And in better words what it finds itself.
function unsupportedIn(element: Y.XmlElement, schema: Schema): string | null {
  const name = element.nodeName;
  const type = schema.nodes[name];
  if (!type) return `the schema has no node "${name}"`;
  const attribute = unknownIn(element.getAttributes() as Values, type.spec.attrs);
  if (attribute) return `the schema's "${name}" has no attribute "${attribute}"`;
  for (const child of element.toArray()) {
    if (child instanceof Y.XmlElement) {
      const found = unsupportedIn(child, schema);
      if (found) return found;
      continue;
    }
    if (!(child instanceof Y.XmlText))
      return `"${name}" holds something that is neither an element nor text`;
    for (const { insert, attributes = {} } of child.toDelta() as {
      insert: unknown;
      attributes?: Values;
    }[]) {
      if (typeof insert !== "string") return "text holds an embedded object";
      for (const [key, value] of Object.entries(attributes)) {
        // Marks that may overlap are stored with a hash behind their name.
        const markName = key.replace(/--[a-zA-Z0-9+/=]{8}$/, "");
        const mark = schema.marks[markName];
        if (!mark) return `the schema has no mark "${markName}"`;
        const unknown = unknownIn((value ?? {}) as Values, mark.spec.attrs);
        if (unknown) return `the schema's mark "${markName}" has no attribute "${unknown}"`;
      }
    }
  }
  return null;
}

function keepContent(binding: Binding, schema: Schema) {
  const convert = binding.createDocumentContent.bind(binding);
  // The node each block was found to be all of.
  const whole = new WeakMap<Y.XmlElement, Node | Node[]>();
  binding.createDocumentContent = () => {
    const { type } = binding;
    const blocks = type.toArray();
    const elements = blocks.filter((block) => block instanceof Y.XmlElement);
    const found: Y.XmlElement[] = [];
    // A page everything was deleted from is an empty one, and not one that does not fit.
    if (blocks.length === 0) binding.hasSharedContent = false;
    binding.type = {
      length: type.length,
      // y-tiptap throws at text that is in no block, and the editor with it.
      toArray() {
        const report = (reason: string) => binding.reportInvalidContent?.(new Error(reason));
        if (elements.length < blocks.length) report("the page has text outside any block");
        for (const element of elements) {
          const node = whole.get(element);
          if (node && binding.mapping.get(element) === node) continue;
          const reason = unsupportedIn(element, schema);
          if (reason) report(reason);
          else found.push(element);
        }
        return elements;
      },
    };
    const missing = updatesMissing(binding.doc);
    const make = schema.node.bind(schema);
    // The conversion makes every node here, so an empty container gets its line where the mapping sees it.
    schema.node = (name, attrs, content, marks) => {
      const own = typeof name === "string" ? schema.nodes[name] : name;
      const none = Array.isArray(content) && content.length === 0;
      return make(name, attrs, own && none && !missing ? [...emptyLineOf(own)] : content, marks);
    };
    try {
      return convert();
    } finally {
      delete (schema as { node?: unknown }).node;
      binding.type = type;
      for (const element of found) {
        const node = binding.mapping.get(element);
        if (node) whole.set(element, node);
      }
    }
  };
}

// Two people who begin to type in one empty line leave two texts in it. y-tiptap has the one who wrote the second
// join them, and joins them itself with the next letter, or with any change of blocks elsewhere on the page: carets
// end up in the wrong words, and what is typed meanwhile is lost or there twice. Here they stay apart, and each
// letter goes into the text it is in.
function keepTextsApart(binding: Binding) {
  const seams = new Set<Y.XmlElement>();
  binding.deferTextMerge = (text) => {
    if (text.nextSibling instanceof Y.XmlText && text.parent instanceof Y.XmlElement)
      seams.add(text.parent);
  };
  const { mapping } = binding;
  const write = binding._prosemirrorChanged.bind(binding);
  binding._prosemirrorChanged = (doc, changes) => {
    for (const line of seams) if (!hasSeam(line)) seams.delete(line);
    if (!seams.size || binding.invalidContentError !== null) return write(doc, changes);
    // Lines that look to y-tiptap as if their texts were one, with the nodes that say what is in them.
    const whole = new Map<Y.XmlElement, { node: Node; apart: () => void }>();
    for (const line of seams) {
      const node = mapping.get(line);
      if (node && !Array.isArray(node) && says(line, node))
        whole.set(line, { node, apart: readAsOne(line) });
    }
    // The first y-tiptap does with a line that differs from the node it is to have is to note the node. It is
    // written here then, and y-tiptap finds nothing left to write.
    mapping.set = (type, node) => {
      const line = whole.get(type as Y.XmlElement);
      if (line && !Array.isArray(node)) {
        const element = type as Y.XmlElement;
        line.apart();
        whole.delete(element);
        // y-tiptap writes the line itself where this does not.
        safely("a line of two texts was not written", () => {
          if (says(element, line.node) && writeLine(binding, element, line.node, node))
            whole.set(element, { node, apart: readAsOne(element) });
        });
      }
      return Map.prototype.set.call(mapping, type, node) as typeof mapping;
    };
    try {
      write(doc, changes);
    } finally {
      delete (mapping as { set?: unknown }).set;
      for (const { apart } of whole.values()) apart();
    }
    // Each text is read from the page again: y-tiptap took the first for all of them.
    for (const line of seams)
      for (const child of line.toArray()) if (child instanceof Y.XmlText) mapping.delete(child);
  };
}

const hasSeam = (line: Y.XmlElement) =>
  !line._item?.deleted &&
  line
    .toArray()
    .some((child) => child instanceof Y.XmlText && child.nextSibling instanceof Y.XmlText);

type Delta = { insert: unknown; attributes?: Record<string, unknown> }[];

// Whether the line's texts are what its node says.
function says(line: Y.XmlElement, node: Node): boolean {
  let text = "";
  for (const child of line.toArray())
    if (child instanceof Y.XmlText)
      for (const { insert } of child.toDelta() as Delta) text += String(insert);
    else text += "\uFFFC";
  let wanted = "";
  node.forEach((child) => void (wanted += child.isText ? child.text! : "\uFFFC"));
  return text === wanted;
}

// As the phone's (`writeSeam` in packages/plume-yjs/src/binding.ts). False where more than text changed.
function writeLine({ mapping }: Binding, line: Y.XmlElement, before: Node, after: Node): boolean {
  if (before === after || before.content.eq(after.content)) return true;
  const change = textChange(before, after);
  if (!change) return false;
  // Marks that may overlap are stored under a name of their own, which is y-tiptap's to make.
  if (change.text.some(({ marks }) => marks.some(({ type }) => !type.excludes(type)))) return false;
  const runs: { type: Y.XmlText; from: number; to: number }[] = [];
  let end = 0;
  for (const child of line.toArray()) {
    const start = end;
    if (child instanceof Y.XmlText)
      runs.push({ type: child, from: start, to: (end += child.length) });
    else {
      const node = mapping.get(child as Y.XmlElement);
      end += node && !Array.isArray(node) ? node.nodeSize : 1;
    }
  }
  const { from, to, text } = change;
  const into = runs.find((run) => run.from <= from && from <= run.to);
  if (end !== before.content.size || !into) return false;
  const gone = before.slice(from, to).content.content;
  const letters = (nodes: readonly Node[]) => nodes.map((node) => node.text).join("");
  if (letters(gone) === letters(text)) {
    // Only marks changed. Letters written again would be others' letters deleted.
    const none = Object.fromEntries(
      gone.flatMap(({ marks }) => marks.map(({ type }) => [type.name, null])),
    );
    let start = from;
    for (const node of text) {
      const stop = start + node.nodeSize;
      const marks = Object.fromEntries(node.marks.map(({ type, attrs }) => [type.name, attrs]));
      for (const run of runs) {
        const [first, last] = [Math.max(start, run.from), Math.min(stop, run.to)];
        if (last > first) run.type.format(first - run.from, last - first, { ...none, ...marks });
      }
      start = stop;
    }
    return true;
  }
  for (const run of runs) {
    const [start, stop] = [Math.max(from, run.from), Math.min(to, run.to)];
    if (stop > start) run.type.delete(start - run.from, stop - start);
  }
  let at = from - into.from;
  for (const node of text) {
    const marks = Object.fromEntries(node.marks.map(({ type, attrs }) => [type.name, attrs]));
    into.type.insert(at, node.text!, marks);
    at += node.nodeSize;
  }
  return true;
}

// Each text has its marks in the order they were put on in it.
function sameMarks(a: Values = {}, b: Values = {}): boolean {
  const said = (marks: Values) =>
    JSON.stringify(
      Object.keys(marks)
        .sort()
        .map((name) => [name, marks[name]]),
    );
  return said(a) === said(b);
}

// Has a line look to y-tiptap as if texts side by side were one, as its node has them: it then finds nothing to
// write. Returns what ends that.
function readAsOne(line: Y.XmlElement): () => void {
  const own = line as unknown as { _length: number; toArray?: () => unknown[] };
  const { _length } = own;
  const children: unknown[] = [];
  const first = new Map<Y.XmlText, Delta>();
  let delta: Delta = [];
  for (const child of line.toArray()) {
    if (!(child instanceof Y.XmlText) || !(child.prevSibling instanceof Y.XmlText))
      children.push(child);
    if (!(child instanceof Y.XmlText)) continue;
    if (!(child.prevSibling instanceof Y.XmlText)) {
      first.set(child, (delta = []));
    }
    for (const part of Y.XmlText.prototype.toDelta.call(child) as Delta) {
      const last = delta.at(-1);
      if (last && typeof last.insert === "string" && sameMarks(last.attributes, part.attributes))
        last.insert += part.insert as string;
      else delta.push({ ...part });
    }
  }
  for (const [text, all] of first) Object.assign(text, { toDelta: () => all });
  own._length = children.length;
  own.toArray = () => children;
  return () => {
    own._length = _length;
    delete own.toArray;
    for (const text of first.keys()) delete (text as { toDelta?: unknown }).toDelta;
  };
}

// Yjs 13.6.33 may keep updates back that it has all for, until the next one comes (yjs#851): the page then lacks
// words that are in it. Once more takes them.
function takeWaiting(doc: Y.Doc) {
  const take = ({ local, origin, meta }: Y.Transaction) => {
    const { pendingStructs } = doc.store;
    if (!pendingStructs || local || meta.has(takeWaiting)) return;
    const again = (transaction: Y.Transaction) => {
      transaction.meta.set(takeWaiting, true);
      Y.applyUpdateV2(doc, pendingStructs.update, origin);
    };
    safely("updates kept back stay so", () => Y.transact(doc, again, origin, false));
  };
  doc.on("afterTransaction", take);
  return () => doc.off("afterTransaction", take);
}

// The element without children around a position in or beside the line that is shown in it, which is not on the page,
// and where that element starts; null for any other. y-tiptap counts below zero for one, and Yjs throws when it looks
// that place up.
export function bareAround(
  page: { toArray(): unknown[] },
  { doc }: EditorState,
  pos: number | null | undefined,
): { element: Y.XmlElement; before: number } | null {
  if (pos === null || pos === undefined || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  if ($pos.parent.isTextblock && $pos.parent.content.size > 0) return null;
  let holder: Y.XmlElement | null = null;
  for (let depth = 0; depth <= $pos.depth && $pos.node(depth).content.size > 0; depth++) {
    const children: unknown[] = (holder ?? page).toArray();
    const child = children[$pos.index(depth)];
    if (child instanceof Y.XmlElement) holder = child;
    else return holder && !children.length ? { element: holder, before: $pos.before(depth) } : null;
  }
  return null;
}

// The letter after a position at the start of a line, as in packages/plume-yjs/src/positions.ts: a line moved past
// another is written as new text in the old places.
const firstLetters = new WeakMap<Y.RelativePosition, Y.ID>();
function noteFirstLetter({ store }: Y.Doc, place: Y.RelativePosition) {
  if (place.item || !place.type || Y.getState(store, place.type.client) <= place.type.clock) return;
  const { content } = Y.getItem(store, place.type) as Y.Item;
  const text = content instanceof Y.ContentType ? content.type : null;
  if (!(text instanceof Y.XmlText)) return;
  const { item } = Y.createRelativePositionFromTypeIndex(text, 0);
  if (item) firstLetters.set(place, item);
}

// What a position is beside, and the line that is in.
function besideOf({ store }: Y.Doc, position: Y.RelativePosition) {
  const item = position.item ?? firstLetters.get(position);
  const id = item ?? position.type;
  if (!id || Y.getState(store, id.client) <= id.clock) return null;
  const beside = Y.getItem(store, id);
  if (!(beside instanceof Y.Item) || beside.deleted) return null;
  let line: unknown = item ? beside.parent : (beside.content as Y.ContentType).type;
  if (line instanceof Y.XmlText) line = line.parent;
  return line instanceof Y.XmlElement ? { beside, line } : null;
}

// The container's own place, for a position in the line shown in it.
const placeOf = ({ element }: { element: Y.XmlElement }) =>
  new Y.RelativePosition(element._item!.id, null, null, -1);

const lastWord = (text: Y.XmlText) =>
  Y.createRelativePositionFromTypeIndex(text, text.length, -1).item;

// What Yjs had before a change, and what that deleted.
type Since = { state: ReadonlyMap<number, number>; isDeleted(id: Y.ID): boolean };

// Several changes may come at once, and what is asked is asked of all of them.
function sinceBefore(before: Since | undefined, transaction: Y.Transaction): Since {
  const isDeleted = (id: Y.ID) => Y.isDeleted(transaction.deleteSet, id);
  return before
    ? { state: before.state, isDeleted: (id) => before.isDeleted(id) || isDeleted(id) }
    : { state: transaction.beforeState, isDeleted };
}

// A page's elements for `holdSelection`, as in packages/plume-yjs/src/tree.ts; `since` is what there was before the change.
function treeOf(
  page: Pick<Y.XmlFragment, "toArray"> & { doc: Y.Doc | null },
  since?: Since,
): Tree<Y.XmlElement> {
  const { store } = page.doc!;
  const isDeleted = ({ client, clock }: Y.ID) => {
    const item = Y.getItem(store, Y.createID(client, clock));
    return !(item instanceof Y.Item) || item.deleted;
  };
  const texts = (element: Y.XmlElement): Y.XmlText[] =>
    element
      .toArray()
      .flatMap((child) =>
        child instanceof Y.XmlText
          ? child.length
            ? [child]
            : []
          : child instanceof Y.XmlElement
            ? texts(child)
            : [],
      );
  const isAfter = ({ client, clock }: Y.ID) => clock >= (since?.state.get(client) ?? 0);
  const elementOf = ({ content }: Y.Item) =>
    content instanceof Y.ContentType && content.type instanceof Y.XmlElement ? content.type : null;
  return {
    children: (of) => (of ?? page).toArray().filter((child) => child instanceof Y.XmlElement),
    name: (of) => of.nodeName,
    parent(of) {
      const item = of._item;
      if (!item || item.deleted) return undefined;
      return (item.parent as unknown) === page ? null : (item.parent as Y.XmlElement);
    },
    latest(of) {
      let item = of._item;
      while (item?.redone) item = Y.getItem(store, item.redone) as Y.Item;
      return item && item !== of._item && item.content instanceof Y.ContentType
        ? (item.content.type as Y.XmlElement)
        : of;
    },
    letters(of) {
      const all = texts(of);
      const [first, last] = [all[0], all.at(-1)];
      if (!first || !last) return [];
      const start = Y.createRelativePositionFromTypeIndex(first, 0).item;
      return [start, lastWord(last)].filter((id) => id !== null);
    },
    isGone: (letter) => isDeleted(letter as Y.ID),
    before(of) {
      const item = of._item!;
      let left = item.left;
      while (left && (left.deleted || isAfter(left.id) || !elementOf(left))) left = left.left;
      const parent = item.parent as unknown;
      return {
        parent: parent === page ? null : (parent as Y.XmlElement),
        element: left && elementOf(left),
      };
    },
    isChanged(of) {
      const isTouched = (text: Y.XmlText) => {
        for (let item = text._start; item; item = item.right)
          if (isAfter(item.id) || (item.deleted && since?.isDeleted(item.id))) return true;
        return false;
      };
      const words = (of.toArray() as unknown[]).filter((child) => child instanceof Y.XmlText);
      return isAfter(of._item!.id) || words.some(isTouched);
    },
    isNew(of) {
      const last = texts(of).at(-1);
      const id = (last && lastWord(last)) ?? of._item?.id;
      return id ? isAfter(id) : false;
    },
  };
}

// What y-tiptap notes of a selection, and what of it that does not say: blocks, cells or a node.
type Noted = Partial<Record<"anchor" | "head", Y.RelativePosition>> & {
  type?: string;
  held?: Held<Y.XmlElement> | null;
};

// What is selected as a change begins. y-tiptap notes nothing of a page that is locked.
const holding = new WeakMap<Binding, Held<Y.XmlElement> | null>();

function hold(binding: Binding, { doc, selection }: EditorState) {
  // prosemirror-tables' own.
  const json = selection.toJSON() as { type: string; anchor: number; head: number };
  const cells = json.type === "cell" ? { anchor: json.anchor, head: json.head } : undefined;
  return holdSelection(treeOf(binding.type as Y.XmlFragment), doc, selection, cells);
}

// Undo brings back the caret from before the change, which y-tiptap notes as the change is made: its ends that are
// in a line shown in an emptied container (`bareAround`).
function bareEnds(before: EditorState): Noted | null {
  const binding = bindingIn(before);
  if (!binding) return null;
  const held = hold(binding, before);
  if (held) return { held };
  const { selection } = before;
  const [anchor, head] = [selection.anchor, selection.head].map((pos) =>
    bareAround(binding.type, before, pos),
  );
  if (!anchor && !head) return null;
  return { ...(anchor && { anchor: placeOf(anchor) }), ...(head && { head: placeOf(head) }) };
}

// What a change that came from the page is to leave selected (the rule is `selectHeld`'s), or null where that is a
// caret that is right already.
function selectedNow(
  transactions: readonly Transaction[],
  before: EditorState,
  state: EditorState,
) {
  const binding = bindingIn(state);
  if (!binding) return null;
  const isUndo = transactions.some((tr) => tr.getMeta(ySyncPluginKey)?.isUndoRedoOperation);
  const undone: Noted | undefined =
    isUndo && yUndoPluginKey.getState(state)?.undoManager.currStackItem?.meta.get(binding);
  const held = undone ? undone.held : holding.get(binding);
  if (held)
    return selectHeld(
      treeOf(binding.type as Y.XmlFragment),
      state.doc,
      held,
      (doc, anchor, head) => Selection.fromJSON(doc, { type: "cell", anchor, head }),
      state.selection.from,
    );
  const inLines = undone ? null : lineEnds(binding, state);
  if (inLines) return inLines;
  // Where the line a caret was in is gone, ProseMirror may select the object that is next.
  const wasText = undone ? undone.type === "text" : before.selection instanceof TextSelection;
  return wasText && !(state.selection instanceof TextSelection)
    ? caretNear(state.doc, state.selection.from)
    : null;
}

function correctUndoCaret(view: EditorView, binding: Binding, endsIn: () => Noted | null) {
  const { undoManager } = yUndoPluginKey.getState(view.state) ?? {};
  if (!undoManager) return () => {};
  const added = ({ stackItem }: { stackItem: { meta: Map<unknown, unknown> } }) => {
    const [ends, selection] = [endsIn(), stackItem.meta.get(binding)];
    if (ends && selection && !undoManager.undoing && !undoManager.redoing)
      stackItem.meta.set(binding, { ...selection, ...ends });
  };
  undoManager.on("stack-item-added", added);
  return () => undoManager.off("stack-item-added", added);
}

// A position in a line by the words and objects in it, without what y-tiptap notes of them. Null for a line that says
// something else.
function placeInLine(line: Y.XmlElement, node: Node, offset: number): Y.RelativePosition | null {
  const objects = node.children.filter((child) => !child.isText);
  const children: unknown[] = line.toArray();
  const words = children.filter((child) => child instanceof Y.XmlText);
  const size = words.reduce((sum, { length }) => sum + length, 0);
  if (size !== node.children.reduce((sum, { text }) => sum + (text?.length ?? 0), 0)) return null;
  let left = offset;
  for (const child of children) {
    if (child instanceof Y.XmlText) {
      if (left <= child.length) return Y.createRelativePositionFromTypeIndex(child, left, -1);
      left -= child.length;
    } else left -= objects.shift()?.nodeSize ?? 1;
    if (left < 0) return null;
  }
  return null;
}

type End = { place: Y.RelativePosition; line: Y.XmlElement; node: Node; offset: number };

// The lines the ends of a selection in text are in as a change begins, and what Yjs had then.
type Ends = { page: Node; anchor: End | null; head: End | null };
const ends = new WeakMap<Binding, Ends>();
const changing = new WeakMap<Binding, Since>();

// A caret in an empty line stays before what someone else writes in it, as one in a text does: y-tiptap takes the
// line's end for it. And y-tiptap looks for a line that says what the caret's did, and takes another that says the same:
// without the old place it does not, and `lineEnds` answers.
function keepCaret(binding: Binding, state: EditorState) {
  const selection = binding.beforeTransactionSelection;
  ends.delete(binding);
  if (!selection) return;
  const noted: Ends = { page: state.doc, anchor: null, head: null };
  for (const [end, was] of [
    ["anchor", "absAnchor"],
    ["head", "absHead"],
  ] as const) {
    let place = selection[end];
    if (!place) continue;
    const at = selection[was];
    const bare = bareAround(binding.type, state, at);
    if (bare) place = selection[end] = placeOf(bare);
    if (place.type && !place.item && !place.tname) place.assoc = -1;
    const $at = state.selection[end === "anchor" ? "$anchor" : "$head"];
    // Where y-tiptap has lost the line, to an error, it is found by where it stands.
    const known = besideOf(binding.doc, place)?.line;
    if (!bare && $at.parent.isTextblock && !(known && binding.mapping.get(known) === $at.parent)) {
      const own = lineAt(treeOf(binding.type as Y.XmlFragment), state.doc, $at.pos);
      place = selection[end] = (own && placeInLine(own, $at.parent, $at.parentOffset)) ?? place;
    }
    noteFirstLetter(binding.doc, place);
    Object.defineProperty(selection, was, { value: null });
    if (!(state.selection instanceof TextSelection)) continue;
    const line = besideOf(binding.doc, place)?.line;
    if (line) noted[end] = { place, line, node: $at.parent, offset: $at.parentOffset };
  }
  ends.set(binding, noted);
}

// The selection in text after a change, or null where y-tiptap has it right: each end is beside what it was.
function lineEnds(binding: Binding, { doc, selection }: EditorState) {
  const noted = ends.get(binding);
  const since = changing.get(binding);
  if (!noted || !since) return null;
  const tree = treeOf(binding.type as Y.XmlFragment, since);
  const now = (end: End | null, at: number) => {
    if (!end) return null;
    const isRight =
      besideOf(binding.doc, end.place) &&
      !saysAnothers(noted.page, end.node, doc.resolve(at).parent);
    return isRight ? null : caretWhereLineWas(tree, doc, end.line, end.node, end.offset);
  };
  const [anchor, head] = [now(noted.anchor, selection.anchor), now(noted.head, selection.head)];
  if (anchor === null && head === null) return null;
  return TextSelection.between(
    doc.resolve(anchor ?? selection.anchor),
    doc.resolve(head ?? selection.head),
  );
}

// The whole page from its start. Where that fails what is shown is behind the page, and writing it would take the
// others' changes back: it is locked until a change is shown.
function showAgain(binding: Binding) {
  safely("the page was not shown", () => binding._forceRerender());
  const isInStep = safely("the page cannot be read", () => {
    const { prosemirrorView } = binding;
    return (
      !prosemirrorView || prosemirrorView.state.doc.content.eq(binding.createDocumentContent())
    );
  });
  // One that does not fit is locked already, and shows what does.
  if (isInStep || binding._invalidContentError) return;
  binding._invalidContentError = new Error("the page could not be shown");
  // The view asks whether it may be edited only when it gets a state.
  const { prosemirrorView } = binding;
  safely("the page looks as if it could be edited", () =>
    prosemirrorView?.updateState(prosemirrorView.state),
  );
}

// The binding's own part in a change, none of which may end it (`safely`). An error costs the caret its place, or
// the page being read or written once more, from its start.
function surviveErrors(binding: Binding) {
  const { mux, beforeAllTransactions: noteCaret, _observeFunction: show } = binding;
  let isWriting = false;
  binding.mux = (run, otherwise) =>
    mux(() => {
      isWriting = true;
      try {
        run();
      } finally {
        isWriting = false;
      }
    }, otherwise);
  binding.beforeAllTransactions = () => {
    // What was typed is in the editor by then and not on the page: a caret read from the two is in neither.
    if (isWriting || binding.beforeTransactionSelection) return;
    const isNoted = safely("the caret's place is not known", () => {
      noteCaret();
      if (!binding.prosemirrorView) return true;
      const { state } = binding.prosemirrorView;
      const held = state.selection instanceof TextSelection ? null : hold(binding, state);
      holding.set(binding, held);
      // An undo keeps this for its redo, and a redo for the next undo.
      const noted = binding.beforeTransactionSelection as Noted | null;
      if (noted && held) noted.held = held;
      keepCaret(binding, state);
      return true;
    });
    if (isNoted) return;
    binding.beforeTransactionSelection = null;
    holding.delete(binding);
  };
  binding._observeFunction = (events, transaction) => {
    const isShown = safely("a change from elsewhere, shown again from the page", () => {
      changing.set(binding, sinceBefore(changing.get(binding), transaction));
      show(events, transaction);
      return true;
    });
    if (isShown) return;
    binding.beforeTransactionSelection = null;
    showAgain(binding);
  };
  const write = binding._prosemirrorChanged.bind(binding);
  binding._prosemirrorChanged = (doc, changes) => {
    const shown = binding.prosemirrorView && ySyncPluginKey.getState(binding.prosemirrorView.state);
    // y-tiptap writes nothing then either.
    const isOther = binding._invalidContentError || shown?.snapshot || shown?.prevSnapshot;
    const before = isOther ? undefined : changes?.[0]?.before;
    const isWritten = (again: readonly Transaction[] | undefined) =>
      safely("what was typed is written again", () => {
        binding.doc.transact(() => {
          const change = before && {
            before,
            after: doc,
            mapping: mappingOf(changes!),
            selection: selected.get(changes![0]!) ?? { from: 0, to: 0 },
          };
          const page = binding.type as Y.XmlFragment;
          const kept = change && keepBlocks(page, change, (element) => forget(binding, element));
          // y-tiptap may find what they are in equal now, and would keep its old notes of what is inside.
          for (const { element } of kept?.around ?? []) binding.mapping.delete(element);
          write(doc, again);
          // It does not look into what it finds equal.
          for (const { element, node } of kept ? [...kept.around, ...kept.changed] : [])
            if (!binding.mapping.has(element)) binding.mapping.set(element, node);
          if (kept) lateIn(binding).note(kept.lost, change!);
        }, ySyncPluginKey);
        return true;
      });
    // y-tiptap notes that a block is written before it is. Without its notes it compares the whole page.
    if (isWritten(changes)) return;
    binding.mapping.clear();
    if (!isWritten(undefined)) binding.mapping.clear();
  };
}

// What was selected as a transaction was made.
const selected = new WeakMap<Transaction, Selection>();

function mappingOf(changes: readonly Transaction[]): Mapping {
  const mapping = new Mapping();
  for (const { mapping: own } of changes) mapping.appendMapping(own);
  return mapping;
}

function forget(binding: Binding, type: Y.XmlElement | Y.XmlText) {
  binding.mapping.delete(type);
  if (type instanceof Y.XmlElement)
    for (const child of type.toArray()) forget(binding, child as Y.XmlElement | Y.XmlText);
}

const late = new WeakMap<Binding, LateLetters>();
function lateIn(binding: Binding): LateLetters {
  const known = late.get(binding);
  if (known) return known;
  const carry = (run: () => void) => void safely("what came late is not carried over", run);
  const made = new LateLetters(binding.doc, binding.type as Y.XmlFragment, carry);
  late.set(binding, made);
  return made;
}

const guarded = new WeakSet<Binding>();

const bindingIn = (state: Parameters<typeof ySyncPluginKey.getState>[0]) =>
  ySyncPluginKey.getState(state)?.binding as unknown as Binding | undefined;

// Before y-tiptap's own plugin, whose view reads the page as it is made.
export const keepingContent = () =>
  new Plugin({
    // TipTap clears a page that was all selected and is empty now of its quotes and lists. When someone else
    // emptied it, that would be on this screen alone, and on the page with the next letter typed here.
    filterTransaction(tr, { selection }) {
      selected.set(tr, selection);
      if (tr.getMeta(ySyncPluginKey)?.isChangeOrigin) tr.setMeta("preventClearDocument", true);
      return true;
    },
    view(view) {
      const binding = bindingIn(view.state);
      // The view is made again when the editor's plugins change, and the binding is not.
      if (binding && !guarded.has(binding)) {
        guarded.add(binding);
        keepContent(binding, view.state.schema);
        keepTextsApart(binding);
        surviveErrors(binding);
      }
      const stops = binding ? [takeWaiting(binding.doc), lateIn(binding).listen()] : [];
      return {
        destroy() {
          for (const stop of stops) stop();
        },
      };
    },
  });

// After it. Says when the page stops fitting and when it fits again.
export function tellingFit(onFit: ((fit: Fit) => void) | undefined) {
  const plugin: Plugin<Noted | null> = new Plugin<Noted | null>({
    state: {
      init: () => null,
      apply: (tr, _ends, before) =>
        (tr.docChanged &&
          !tr.getMeta(ySyncPluginKey) &&
          safely("the caret undo brings back", () => bareEnds(before))) ||
        null,
    },
    // Someone else may have made one character of the two at the caret.
    appendTransaction(transactions, before, state) {
      if (!transactions.some((tr) => tr.getMeta(ySyncPluginKey)?.isChangeOrigin)) return null;
      const { selection } = state;
      const now = safely("what was selected is not found", () =>
        selectedNow(transactions, before, state),
      );
      // Also when it is the same: it may stand in for what was selected.
      if (now) return state.tr.setSelection(now);
      if (!(selection instanceof TextSelection)) return null;
      const between = () => {
        const [anchor, head] = [selection.$anchor, selection.$head].map(betweenCharacters) as [
          number,
          number,
        ];
        if (anchor === selection.anchor && head === selection.head) return null;
        return state.tr.setSelection(TextSelection.create(state.doc, anchor, head));
      };
      return safely("the caret may be inside a character", between);
    },
    view(view) {
      const binding = bindingIn(view.state);
      if (!binding) return {};
      let told = "";
      let waited = updatesMissing(binding.doc);
      const tell = () => {
        const error = binding.invalidContentError;
        const fit: Fit = error
          ? { fits: false, reason: updatesMissing(binding.doc) ? null : error.message }
          : { fits: true };
        const now = error ? JSON.stringify(fit) : "";
        if (now === told) return;
        told = now;
        safely("nobody was told whether the page fits", () => onFit?.(fit));
      };
      // The missing update may have been about something else, and nothing here changed.
      const settle = () => {
        const waiting = updatesMissing(binding.doc);
        if (waiting !== waited && binding.invalidContentError && binding.prosemirrorView)
          showAgain(binding);
        waited = waiting;
        holding.delete(binding);
        ends.delete(binding);
        changing.delete(binding);
        tell();
      };
      binding.doc.on("afterAllTransactions", settle);
      const stop = correctUndoCaret(view, binding, () => plugin.getState(view.state) ?? null);
      tell();
      return {
        update: tell,
        destroy() {
          stop();
          binding.doc.off("afterAllTransactions", settle);
        },
      };
    },
  });
  return plugin;
}
