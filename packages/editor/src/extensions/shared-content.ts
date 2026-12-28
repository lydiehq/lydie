// Nothing is ever deleted from a shared page to make it fit: the rule of the phone's binding
// (packages/plume-yjs/AGENTS.md), for y-tiptap's. With `onInvalidContent` y-tiptap leaves out what it cannot
// place, keeps it in the document and stops editing until the page fits. Here is what it does not cover.
import { betweenCharacters, emptyLineOf, lineChange } from "@lydie/plume";
import type { Fragment, Node, Schema } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { ProsemirrorBinding } from "@tiptap/y-tiptap";
import * as Y from "yjs";

// Whether the editor can show all the page holds. It cannot be edited while it does not. `reason` is null while
// updates the page builds on are missing, which may put it right.
export type Fit = { fits: true } | { fits: false; reason: string | null };

type Values = Record<string, unknown>;

// What y-tiptap's binding has and does not declare.
type Binding = Omit<ProsemirrorBinding, "type" | "deferTextMerge" | "_prosemirrorChanged"> & {
  type: Pick<Y.XmlFragment, "length" | "toArray">;
  hasSharedContent: boolean;
  createDocumentContent(): Fragment;
  deferTextMerge?: (text: Y.XmlText) => void;
  _prosemirrorChanged(doc: Node, changes?: readonly Transaction[]): void;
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
// join them, and joins them itself with the next letter: carets end up in the wrong words, and what is typed
// meanwhile is lost or there twice. Here they stay apart, and each letter goes into the text it is in.
function keepTextsApart(binding: Binding, shown: () => Node) {
  binding.deferTextMerge = () => {};
  const write = binding._prosemirrorChanged.bind(binding);
  binding._prosemirrorChanged = (doc, changes) => {
    if (binding.invalidContentError === null)
      binding.doc.transact(() => writeLine(binding, shown(), doc), ySyncPluginKey);
    write(doc, changes);
  };
}

// As the phone's (`writeLine` in packages/plume-yjs/src/binding.ts). What it wrote counts as written: y-tiptap
// passes over a line whose node it has.
function writeLine({ mapping }: Binding, before: Node, after: Node) {
  const change = lineChange(before, after);
  if (!change) return;
  // Marks that may overlap are stored under a name of their own, which is y-tiptap's to make.
  if (change.text.some(({ marks }) => marks.some(({ type }) => !type.excludes(type)))) return;
  let line: unknown;
  for (const [type, node] of mapping)
    if (node === change.before) {
      line = type;
      break;
    }
  if (!(line instanceof Y.XmlElement)) return;
  const children = line.toArray();
  const seam = children.some(
    (child, index) => child instanceof Y.XmlText && children[index + 1] instanceof Y.XmlText,
  );
  if (!seam) return;
  const runs: { type: Y.XmlText; from: number; to: number }[] = [];
  let end = 0;
  for (const child of children) {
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
  if (end !== change.before.content.size || !into) return;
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
  for (const run of runs) mapping.delete(run.type);
  // What the line is in too: a container that has its old node would show the old line again.
  let holder: unknown = line;
  for (const node of [...change.path].reverse()) {
    if (!(holder instanceof Y.XmlElement)) break;
    mapping.set(holder, node);
    holder = holder.parent;
  }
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
    Y.transact(doc, again, origin, false);
  };
  doc.on("afterTransaction", take);
  return () => doc.off("afterTransaction", take);
}

const bindingIn = (state: Parameters<typeof ySyncPluginKey.getState>[0]) =>
  ySyncPluginKey.getState(state)?.binding as unknown as Binding | undefined;

// Before y-tiptap's own plugin, whose view reads the page as it is made.
export const keepingContent = () =>
  new Plugin({
    view(view) {
      const binding = bindingIn(view.state);
      let shown = view.state.doc;
      if (binding) {
        keepContent(binding, view.state.schema);
        keepTextsApart(binding, () => shown);
      }
      const stop = binding && takeWaiting(binding.doc);
      return {
        update: (_view, previous) => void (shown = previous.doc),
        destroy: () => stop?.(),
      };
    },
  });

// After it. Says when the page stops fitting and when it fits again.
export const tellingFit = (onFit: ((fit: Fit) => void) | undefined) =>
  new Plugin({
    // Someone else may have made one character of the two at the caret.
    appendTransaction(transactions, _old, state) {
      if (!transactions.some((tr) => tr.getMeta(ySyncPluginKey)?.isChangeOrigin)) return null;
      const { selection } = state;
      if (!(selection instanceof TextSelection)) return null;
      const [anchor, head] = [selection.$anchor, selection.$head].map(betweenCharacters) as [
        number,
        number,
      ];
      if (anchor === selection.anchor && head === selection.head) return null;
      return state.tr.setSelection(TextSelection.create(state.doc, anchor, head));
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
        onFit?.(fit);
      };
      // The missing update may have been about something else, and nothing here changed.
      const settle = () => {
        const waiting = updatesMissing(binding.doc);
        if (waiting === waited) return;
        waited = waiting;
        if (binding.invalidContentError && binding.prosemirrorView) binding._forceRerender();
        tell();
      };
      // A caret in an empty line stays before what someone else writes in it, as one in a text does: y-tiptap
      // takes the line's end for it.
      const keepCaret = () => {
        const selection = binding.beforeTransactionSelection;
        for (const place of [selection?.anchor, selection?.head])
          if (place?.type && !place.item && !place.tname) place.assoc = -1;
      };
      binding.doc.on("beforeAllTransactions", keepCaret);
      binding.doc.on("afterAllTransactions", settle);
      tell();
      return {
        update: tell,
        destroy() {
          binding.doc.off("beforeAllTransactions", keepCaret);
          binding.doc.off("afterAllTransactions", settle);
        },
      };
    },
  });
