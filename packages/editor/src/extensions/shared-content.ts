// Nothing is ever deleted from a shared page to make it fit. With `onInvalidContent` y-tiptap leaves out
// what it cannot place, keeps it in the document and stops editing until the page fits. Here is what it
// does not cover.
import { Fragment } from "@tiptap/pm/model";
import type { Node, NodeType, Schema } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { ProsemirrorBinding } from "@tiptap/y-tiptap";
import * as Y from "yjs";

// Whether the editor can show all the page holds. It cannot be edited while it does not. `reason` is null while
// updates the page builds on are missing, which may put it right.
export type Fit = { fits: true } | { fits: false; reason: string | null };

type Values = Record<string, unknown>;

// What y-tiptap's binding has and does not declare.
type Binding = Omit<ProsemirrorBinding, "type"> & {
  type: Pick<Y.XmlFragment, "length" | "toArray">;
  hasSharedContent: boolean;
  createDocumentContent(): Fragment;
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

// Two edits to a shared page can leave a list item, a quote or a callout without any line. It is shown
// with the empty line it would have been made with, which is written once someone types in it. Only where
// a second one fits too, as two people may write theirs at once. And not a table or a row, which would get
// cells nobody made.
function emptyLineOf(type: NodeType): readonly Node[] {
  if (["table", "row"].includes(type.spec.tableRole as string)) return [];
  const { contentMatch } = type;
  const fill = contentMatch.fillBefore(Fragment.empty, true);
  let line = fill?.firstChild;
  while (line && !line.isTextblock) line = line.firstChild;
  if (!fill || !line) return [];
  return contentMatch.matchFragment(fill)?.matchFragment(fill)?.validEnd ? fill.content : [];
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

const bindingIn = (state: Parameters<typeof ySyncPluginKey.getState>[0]) =>
  ySyncPluginKey.getState(state)?.binding as unknown as Binding | undefined;

// Before y-tiptap's own plugin, whose view reads the page as it is made.
export const keepingContent = () =>
  new Plugin({
    view(view) {
      const binding = bindingIn(view.state);
      if (binding) keepContent(binding, view.state.schema);
      return {};
    },
  });

// After it. Says when the page stops fitting and when it fits again.
export const tellingFit = (onFit: ((fit: Fit) => void) | undefined) =>
  new Plugin({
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
      binding.doc.on("afterAllTransactions", settle);
      tell();
      return {
        update: tell,
        destroy: () => binding.doc.off("afterAllTransactions", settle),
      };
    },
  });
