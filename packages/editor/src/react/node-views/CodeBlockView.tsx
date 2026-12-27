import type { NodeViewRenderer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactPortal } from "react";
import { createPortal } from "react-dom";

import { grammarsVersion, lowlight, subscribeGrammars } from "../../extensions/code-highlight";
import { useLydieEditorSlots } from "../context";
import type { CodeBlockToolbarProps } from "../context";

// The highlighted languages, once their grammars have loaded (empty until then).
function useLanguages() {
  const loaded = useSyncExternalStore(subscribeGrammars, grammarsVersion);
  return loaded ? lowlight.listLanguages().sort() : [];
}

const EditableContext = createContext(true);

type ToolbarProps = {
  language: string | null;
  onLanguageChange: (language: string | null) => void;
  copy: () => Promise<void>;
};

function Toolbar({ language, onLanguageChange, copy }: ToolbarProps) {
  const { renderCodeBlockToolbar } = useLydieEditorSlots();
  const isEditable = useContext(EditableContext);
  const languages = useLanguages();
  const toolbar: CodeBlockToolbarProps = {
    language,
    languages: language && !languages.includes(language) ? [language, ...languages] : languages,
    onLanguageChange,
    isEditable,
    copy,
  };
  return renderCodeBlockToolbar ? (
    renderCodeBlockToolbar(toolbar)
  ) : (
    <FallbackToolbar {...toolbar} />
  );
}

// The toolbars of one editor's code blocks, drawn as portals by one component
// (CodeBlockToolbars, in LydieEditor). TipTap's ReactRenderer copies its map of every renderer
// each time one mounts or goes, which made opening and closing a document with many code blocks
// quadratic in them. A block's toolbar is mounted only once it is first wanted (the pointer over
// the block, focus or the caret in it), so a document opens without a language picker per code
// block; in a read-only editor all of them at idle, since Tab must reach the copy buttons.
type Block = {
  dom: HTMLElement;
  slot: HTMLElement;
  props: ToolbarProps;
  portal: ReactPortal | null;
};

type ToolbarHost = {
  add: (id: string, block: Omit<Block, "portal">) => void;
  setLanguage: (id: string, language: string | null) => void;
  remove: (id: string) => void;
  setEditable: (editable: boolean) => void;
  subscribe: (listener: () => void) => () => void;
  portals: () => ReactPortal[];
};

function createToolbarHost(editor: Editor): ToolbarHost {
  const blocks = new Map<string, Block>();
  const ids = new WeakMap<Node, string>();
  const listeners = new Set<() => void>();
  let portals: ReactPortal[] = [];
  let dirty = false;
  let queued = false;
  // Many toolbars mount in one go (a read-only document opening): one render for all of them.
  const changed = () => {
    dirty = true;
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const listener of [...listeners]) listener();
    });
  };
  const draw = (id: string, block: Block) => {
    block.portal = createPortal(<Toolbar {...block.props} />, block.slot, id);
    changed();
  };
  const activate = (id: string) => {
    const block = blocks.get(id);
    if (block && !block.portal) draw(id, block);
  };
  let idle = false;
  const activateAllAtIdle = () => {
    if (idle) return;
    idle = true;
    const run = () => {
      idle = false;
      if (editor.isEditable) return;
      for (const id of blocks.keys()) activate(id);
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1000 });
    else setTimeout(run, 0);
  };

  // The block holding the caret shows its toolbar (`data-caret`): on a touch screen there is no
  // hover, and focus stays on the editor's root, outside the block.
  let caret: HTMLElement | null = null;
  editor.on("selectionUpdate", () => {
    const { $from } = editor.state.selection;
    let dom: Node | null = null;
    for (let depth = $from.depth; depth > 0; depth--) {
      if ($from.node(depth).type.name === "codeBlock") {
        dom = editor.view.nodeDOM($from.before(depth));
        break;
      }
    }
    const next = dom instanceof HTMLElement ? dom : null;
    if (next === caret) return;
    caret?.removeAttribute("data-caret");
    caret = next;
    if (!next) return;
    next.setAttribute("data-caret", "");
    const id = ids.get(next);
    if (id) activate(id);
  });

  return {
    add(id, block) {
      const entry: Block = { ...block, portal: null };
      blocks.set(id, entry);
      ids.set(block.dom, id);
      if (!editor.isEditable) activateAllAtIdle();
      const wanted = () => activate(id);
      block.dom.addEventListener("pointerenter", wanted, { once: true });
      block.dom.addEventListener("focusin", wanted, { once: true });
    },
    setLanguage(id, language) {
      const block = blocks.get(id);
      if (!block || block.props.language === language) return;
      block.props = { ...block.props, language };
      if (block.portal) draw(id, block);
    },
    remove(id) {
      const block = blocks.get(id);
      if (!block) return;
      blocks.delete(id);
      if (block.dom === caret) caret = null;
      if (block.portal) changed();
    },
    setEditable(editable) {
      if (!editable) activateAllAtIdle();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    portals() {
      if (dirty) {
        portals = [];
        for (const block of blocks.values()) if (block.portal) portals.push(block.portal);
        dirty = false;
      }
      return portals;
    },
  };
}

const toolbarHosts = new WeakMap<Editor, ToolbarHost>();

function toolbarHostOf(editor: Editor) {
  let host = toolbarHosts.get(editor);
  if (!host) {
    host = createToolbarHost(editor);
    toolbarHosts.set(editor, host);
  }
  return host;
}

export function CodeBlockToolbars({ editor, editable }: { editor: Editor; editable: boolean }) {
  const host = toolbarHostOf(editor);
  useEffect(() => host.setEditable(editable), [host, editable]);
  const portals = useSyncExternalStore(host.subscribe, host.portals, host.portals);
  return <EditableContext value={editable}>{portals}</EditableContext>;
}

let nextBlockId = 0;

const el = (tag: string, className: string) => {
  const node = document.createElement(tag);
  node.className = className;
  return node;
};

// Shown while the block is hovered, holds the caret or focus, or its language menu is open
// (React Aria marks the open Select `data-open`); always on screens without hover.
const SLOT =
  "absolute top-2 right-2 opacity-0 transition-opacity group-hover/code:opacity-100 group-data-[caret]/code:opacity-100 focus-within:opacity-100 has-[[data-open]]:opacity-100 [@media(hover:none)]:opacity-100";

// v1's CodeBlockComponent: a bordered block, here with a toolbar in the corner (the language and
// a copy button), which the host draws through `renderCodeBlockToolbar`.
// A plain ProseMirror node view with only the toolbar in React (a portal, see ToolbarHost):
// TipTap's React node views move their content element in a ref callback that reads the DOM
// selection, which forces a layout per block, and opening a document with hundreds of code
// blocks spent most of its time there.
export const codeBlockView: NodeViewRenderer = ({ editor, node: initial, getPos }) => {
  let node = initial;
  const dom = el("div", "group/code relative");
  const frame = el(
    "div",
    "relative flex overflow-x-auto rounded-lg border border-gray-200 bg-gray-50 p-[0.75em]",
  );
  const pre = el("pre", "m-0! grow");
  const code = document.createElement("code");
  const languageOf = (n: ProseMirrorNode) => (n.attrs.language as string | null) ?? null;
  const onLanguageChange = (language: string | null) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "language", language));
  };
  const copy = () => copyText(node.textContent);
  const host = toolbarHostOf(editor);
  const id = `code-toolbar-${String(nextBlockId++)}`;
  const slot = el("div", SLOT);
  slot.contentEditable = "false";
  pre.append(code);
  frame.append(pre, slot);
  dom.append(frame);
  host.add(id, { dom, slot, props: { language: languageOf(node), onLanguageChange, copy } });
  return {
    dom,
    contentDOM: code,
    update(next) {
      if (next.type !== node.type) return false;
      node = next;
      host.setLanguage(id, languageOf(next));
      return true;
    },
    stopEvent: (event) => slot.contains(event.target as Node),
    // Only the code's own content is ProseMirror's; the toolbar's DOM is React's.
    ignoreMutation: (mutation) => mutation.type !== "selection" && !code.contains(mutation.target),
    destroy: () => host.remove(id),
  };
};

async function copyText(text: string) {
  if (!navigator.clipboard) throw new Error("The clipboard is not available here.");
  await navigator.clipboard.writeText(text);
}

function FallbackToolbar({
  language,
  languages,
  onLanguageChange,
  isEditable,
  copy,
}: CodeBlockToolbarProps) {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="flex items-center gap-3 text-sm font-medium text-gray-700">
      {isEditable ? (
        <select
          aria-label="Code language"
          value={language ?? ""}
          onChange={(event) => onLanguageChange(event.target.value || null)}
          className="bg-transparent outline-none"
        >
          <option value="">auto</option>
          {languages.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      ) : (
        language && <span>{language}</span>
      )}
      <button type="button" onClick={() => void copy().then(() => setCopied(Date.now()))}>
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
