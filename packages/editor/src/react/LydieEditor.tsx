import { shift } from "@floating-ui/dom";
import { isMacOS } from "@tiptap/core";
import type { AnyExtension, Editor, FocusPosition, JSONContent } from "@tiptap/core";
import type { RuleContext } from "@tiptap/extension-drag-handle";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorState, Selection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { EditorContent, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactElement,
  ReactNode,
} from "react";
import type { Doc as YDoc } from "yjs";

import { contentLineStart } from "../content-layout";
import { collaborationChunk, createLydieExtensions } from "../extensions";
import { bubbleMenuKey } from "../extensions/block-drag";
import { BlockSelection } from "../extensions/block-selection";
import type { Fit } from "../extensions/shared-content";
import { filterSlashItems } from "../extensions/slash-commands";
import type { SlashCommandItem } from "../extensions/slash-commands";
import { isToggle } from "../extensions/turn-into";
import type { WikiLinkAttrs } from "../extensions/wiki-link";
import type {
  CreateSubPage,
  SearchDocuments,
  WikiLinkSuggestion,
} from "../extensions/wiki-link-suggestion";
import { lazyChunk } from "../lazy-chunk";
import { recallUndo, rememberUndo } from "../undo-memory";
import { addBlockAt } from "./add-block";
import { blockMenuFor } from "./block-menu";
import { LydieEditorSlotsContext } from "./context";
import type {
  BlockMenuProps,
  CodeBlockToolbarProps,
  EmbedRenderProps,
  HandleHint,
  HandleHintProps,
  TableHandleProps,
} from "./context";
import { DefaultSuggestionList } from "./DefaultSuggestionList";
import { dragHandleKey, dragHandlePointer, dragHandlePointerKey } from "./drag-handle-pointer";
import { selectedBlocksAt, startBlockDrag } from "./drag-preview";
import { calloutView } from "./node-views/callout-view";
import { CodeBlockToolbars, codeBlockView } from "./node-views/CodeBlockView";
import { EmbedView } from "./node-views/EmbedView";
import { mathBlockView, mathInlineView } from "./node-views/math-view";
import { rawBlockView, rawInlineView } from "./node-views/raw-view";
import { createSuggestionStore } from "./suggestion-store";
import type { SuggestionMenuProps, SuggestionStore } from "./suggestion-store";
import { SuggestionPopup } from "./SuggestionPopup";
import { TableControls } from "./TableControls";

export type LydieEditorProps = {
  // ProseMirror JSON. Read on mount and whenever it changes to something the editor did not emit
  // itself. Ignored with `collab` (the Yjs document is the content then).
  content?: JSONContent;
  onUpdate?: (content: JSONContent, editor: Editor) => void;
  // What can be undone outlives the editor, for the next one with this name on the same page. Not with `collab`.
  undoName?: string;
  // Called with the editor instance once it exists (and again if it is recreated for a new ydoc).
  onCreate?: (editor: Editor) => void;
  editable?: boolean;
  autofocus?: FocusPosition;
  // A collaborative binding (hosted mode): the document, the provider's awareness for other
  // people's carets, and read-only access. Without it the editor edits `content` (Markdown path).
  collab?: {
    ydoc: YDoc;
    awareness?: unknown;
    readOnly?: boolean;
    field?: string;
    user?: { name: string; color: string };
    renderCaret?: (user: Record<string, unknown>) => HTMLElement;
    renderSelection?: (user: Record<string, unknown>) => Record<string, string>;
    // The page holds something this editor cannot show, and is read-only until it fits again.
    onFit?: (fit: Fit) => void;
  };
  placeholder?: string;
  fullWidth?: boolean;
  className?: string;
  "aria-label"?: string;
  // `/` menu entries. Without them the `/` menu is off.
  slashItems?: readonly SlashCommandItem[];
  renderSlashMenu?: (props: SuggestionMenuProps<SlashCommandItem>) => ReactNode;
  // Replaces the default `/` filter (prefix, then substring), e.g. to rank fuzzily or by use.
  filterSlashItems?: (items: readonly SlashCommandItem[], query: string) => SlashCommandItem[];
  // `[[` link search. Without it the `[[` popup is off (typing `[[Note]]` still makes a link).
  searchDocuments?: SearchDocuments;
  renderWikiLinkMenu?: (props: SuggestionMenuProps<WikiLinkSuggestion>) => ReactNode;
  onOpenWikiLink?: (attrs: WikiLinkAttrs) => void;
  // Creates a sub-page of the open document (Mod-Alt-9 and the `+` menu, which is drawn by
  // `renderWikiLinkMenu`; its first item has `create: true`). Without it both are off.
  createSubPage?: CreateSubPage;
  onOpenLink?: (editor: Editor) => void;
  // Shown over a non-empty text selection (v1's dark formatting bar).
  bubbleMenu?: (editor: Editor) => ReactNode;
  // Show it over a selection in a read-only editor too (someone who may comment, not edit). The
  // menu then has to leave out what changes the document.
  bubbleMenuWhenReadOnly?: boolean;
  // Content of the block drag handle (v1 used a dotted grip icon). A function gets the block under
  // the pointer, so the handle can show its type (a heading's "H2") in place of the hover label
  // the document styles would otherwise add next to it.
  dragHandle?: ReactNode | ((block: DragHandleBlock | null) => ReactNode);
  // Content of Notion's `+` left of the grip: a click adds an empty block below the block (with
  // Option or Alt, above) and opens the `/` menu in it; on an empty line it opens it there.
  addBlockButton?: ReactNode;
  // Wraps the `+` and the grip in the host's tooltip, with Notion's hints ("Drag to move").
  renderHandleHint?: (props: HandleHintProps) => ReactNode;
  // A code block's corner (language and copy), shown while the block is hovered or holds the
  // caret. Without it a plain fallback shows.
  renderCodeBlockToolbar?: (props: CodeBlockToolbarProps) => ReactNode;
  // The grip on a hovered table's row or column and its menu (the editor positions it and
  // supplies the actions). Without it a plain fallback shows.
  renderTableHandle?: (props: TableHandleProps) => ReactNode;
  // The block menu a click on the drag handle opens (turn into, duplicate, move, delete), drawn
  // by the host with the actions the editor supplies. Without it the handle only drags.
  renderBlockMenu?: (props: BlockMenuProps) => ReactNode;
  // Renders `![[embeds]]` (read when the editor is created; without it they show as source).
  renderEmbed?: (props: EmbedRenderProps) => ReactNode;
  // Extra extensions, e.g. from plugins. Read once, when the editor is created.
  extensions?: AnyExtension[];
};

// The block the drag handle is on. `label` is its short type, set for headings ("H1"…"H6").
export type DragHandleBlock = { type: string; label?: string };

// Blocks whose first line is the block itself, as a list item's is: a quote's bar and a footnote's
// number start on it, and a toggle's chevron. Callouts and directives have a header row of their
// own, which is theirs.
function firstLineIsParent(parent: ProseMirrorNode | null) {
  return (
    parent?.type.name === "blockquote" ||
    parent?.type.name === "footnoteDefinition" ||
    isToggle(parent)
  );
}

// As in Notion, the handle is for the innermost block on the pointer's row, wherever it is across
// the row, margin included (no edge detection, which hands the row to an outer block left of an
// indented one, on the way to its handle).
const noop = () => {};

const DRAG_HANDLE_NESTED = {
  edgeDetection: "none" as const,
  rules: [
    // A cell's content is not a block of its own: the table's grips move rows and columns, and the
    // block handle stays on the table as a whole.
    {
      id: "notInsideTableCells",
      evaluate: ({ $pos, depth }: RuleContext) => {
        for (let d = depth - 1; d > 0; d--) {
          const name = $pos.node(d).type.name;
          if (name === "tableCell" || name === "tableHeader") return 1000;
        }
        return 0;
      },
    },
    // Blocks in a column have handles of their own; a column has none (it is moved by its
    // blocks), and the row loses to the block under the pointer.
    {
      id: "columnsByTheirBlocks",
      evaluate: ({ node }: RuleContext) =>
        node.type.name === "column" ? 1000 : node.type.name === "columnList" ? 500 : 0,
    },
    // The first block of a quote, footnote or toggle is the container; so is the first item of a
    // list that opens a quote (`> - item`).
    {
      id: "firstLineIsTheBlock",
      evaluate: ({ node, parent, isFirst, $pos, depth }: RuleContext) => {
        if (!isFirst) return 0;
        if (firstLineIsParent(parent)) return 1000;
        const item = node.type.name === "listItem" || node.type.name === "taskItem";
        return item &&
          depth > 2 &&
          $pos.index(depth - 2) === 0 &&
          firstLineIsParent($pos.node(depth - 2))
          ? 1000
          : 0;
      },
    },
  ],
};
// Left of the block, and pushed inside the editor's scroller when the editor is too narrow for it
// to fit in the margin (a split pane).
const HANDLE_POSITION = {
  placement: "left-start" as const,
  strategy: "absolute" as const,
  middleware: [shift({ crossAxis: true, padding: 2 })],
};
const BUBBLE_OPTIONS = { placement: "bottom" as const };

type BubbleProps = { editor: Editor; state: EditorState; from: number; to: number };

// v1's rule: show for a real text selection, not for empty or whitespace-only ranges.
function shouldShowBubble({ editor, state, from, to }: BubbleProps, whenReadOnly = false) {
  if ((!editor.isEditable && !whenReadOnly) || state.selection.empty) return false;
  // Blocks dragged from the handle are selected while they move.
  if (editor.view.dragging) return false;
  // Whole cells (a table grip's row or column) have the table menu instead.
  if (
    state.selection instanceof NodeSelection ||
    state.selection instanceof CellSelection ||
    state.selection instanceof BlockSelection
  ) {
    return false;
  }
  return state.doc.textBetween(from, to).trim().length > 0;
}

type BuildOptions = {
  collab: LydieEditorProps["collab"];
  placeholder: string | undefined;
  hasSlashItems: boolean;
  hasSearch: boolean;
  hasCreatePage: boolean;
  // Without it Mod-k leaves the selection alone and bubbles to the host (its command palette).
  hasOpenLink: boolean;
  hasEmbed: boolean;
  extensions: AnyExtension[] | undefined;
};

// The latest props, for callbacks that read them when they run (the extensions are built once per
// binding). A plain store rather than a ref: it is handed to them while rendering, which the React
// Compiler refuses for a ref.
type Latest<T> = { get: () => T; set: (value: T) => void };

function createLatest<T>(value: T): Latest<T> {
  let current = value;
  return {
    get: () => current,
    set: (next) => {
      current = next;
    },
  };
}

// The value last made for a key: the editor's extensions are rebuilt only with the binding (as the
// editor is) and read the other props once, which useMemo's dependencies, checked by the React
// Compiler, cannot say.
function lastByKey<T>() {
  let last: { key: readonly unknown[]; value: T } | undefined;
  return (key: readonly unknown[], make: () => T) => {
    if (!last || last.key.some((k, i) => k !== key[i])) last = { key, value: make() };
    return last.value;
  };
}

function buildExtensions(
  latest: Latest<LydieEditorProps>,
  slashStore: SuggestionStore<SlashCommandItem>,
  wikiStore: SuggestionStore<WikiLinkSuggestion>,
  pageStore: SuggestionStore<WikiLinkSuggestion>,
  options: BuildOptions,
) {
  return createLydieExtensions({
    placeholder: options.placeholder,
    collaboration: options.collab
      ? {
          document: options.collab.ydoc,
          field: options.collab.field,
          awareness: options.collab.awareness,
          user: options.collab.user,
          renderCaret: options.collab.renderCaret,
          renderSelection: options.collab.renderSelection,
          // The editor may be made while React renders.
          onFit: (fit) => queueMicrotask(() => latest.get().collab?.onFit?.(fit)),
        }
      : undefined,
    slashItems: () => latest.get().slashItems ?? [],
    slashFilter: (items, query) =>
      latest.get().filterSlashItems?.(items, query) ?? filterSlashItems(items, query),
    slashRender: options.hasSlashItems ? slashStore.render : undefined,
    searchDocuments: options.hasSearch
      ? (query) => latest.get().searchDocuments?.(query) ?? Promise.resolve([])
      : undefined,
    wikiLinkRender: wikiStore.render,
    createSubPage: options.hasCreatePage
      ? (title) => latest.get().createSubPage?.(title) ?? Promise.resolve(null)
      : undefined,
    pageRender: pageStore.render,
    onOpenWikiLink: (attrs) => latest.get().onOpenWikiLink?.(attrs),
    onOpenLink: options.hasOpenLink ? (editor) => latest.get().onOpenLink?.(editor) : undefined,
    nodeViews: {
      callout: calloutView,
      codeBlock: codeBlockView,
      mathBlock: mathBlockView,
      mathInline: mathInlineView,
      rawBlock: rawBlockView,
      rawInline: rawInlineView,
      ...(options.hasEmbed ? { embed: ReactNodeViewRenderer(EmbedView) } : {}),
    },
    extensions: options.extensions,
  });
}

// TipTap's drag handle imports its Yjs support (y-tiptap, yjs) whether or not the document is
// collaborative, so it loads on its own, fetched once the editor module is evaluated: it only
// appears on hover.
const dragHandleChunk = lazyChunk(() =>
  import("@tiptap/extension-drag-handle-react").then((handle) => ({
    DragHandle: handle.DragHandle,
  })),
);
type DragHandleModule = NonNullable<ReturnType<typeof dragHandleChunk.value>>;
if (typeof window !== "undefined") {
  const idle =
    (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback ??
    ((fn: () => void) => setTimeout(fn, 1000));
  idle(() => void dragHandleChunk.load().catch(noop));
}

// Without the chunk there is no handle. An editor mounted after a failed load tries again.
function LazyBlockDragHandle(props: Omit<BlockDragHandleProps, "chunk">) {
  const chunk = useSyncExternalStore(dragHandleChunk.subscribe, dragHandleChunk.get);
  useEffect(() => {
    const { status } = dragHandleChunk.get();
    if (status === "idle" || status === "failed") dragHandleChunk.load().catch(noop);
  }, []);
  return chunk.status === "ready" ? <BlockDragHandle {...props} chunk={chunk.value} /> : null;
}

type HandleState = { block: DragHandleBlock; lineHeight: number | undefined };

const blockOf = (node: ProseMirrorNode): DragHandleBlock =>
  node.type.name === "heading"
    ? { type: node.type.name, label: `H${String(node.attrs.level)}` }
    : { type: node.type.name };

function lineHeightOf(dom: Element | null) {
  const lineHeight =
    dom instanceof HTMLElement ? Number.parseFloat(getComputedStyle(dom).lineHeight) : Number.NaN;
  return Number.isFinite(lineHeight) ? lineHeight : undefined;
}

// A bulleted or numbered item's marker is drawn outside the <li>, in the list's padding. As in
// Notion the marker belongs to the block, so the handle goes left of it: measured from the list's
// left edge, a top-level item's handle shares the paragraphs' column. Task items keep their
// checkbox inside the <li> and need nothing. A table's wrapper is the text column itself,
// unpadded, so its handle is measured from the column's edge, not a padded box's. A bare embed (a
// collection) spans the page (editor-content.css) and its title is text, in the text column
// (`[data-embed-column]`): its handle sits where a paragraph's does, a block padding (the title's
// right margin) left of the text column. A divider's handle, a line of text tall, is centred on it.
function handleAnchor(dom: Element | null) {
  if (dom?.tagName === "HR") {
    return {
      getBoundingClientRect: () => {
        const box = dom.getBoundingClientRect();
        const height = lineHeightOf(dom) ?? box.height;
        return new DOMRect(box.left, box.top + (box.height - height) / 2, box.width, height);
      },
    };
  }
  const table = dom?.querySelector(":scope > table");
  const embed = !table && dom?.querySelector("[data-embed-bare]");
  if (dom && embed) {
    return {
      getBoundingClientRect: () => {
        const box = dom.getBoundingClientRect();
        const title = embed.querySelector("[data-embed-column], [data-embed-inset]");
        if (!title) return box;
        const padding = Number.parseFloat(getComputedStyle(title).marginRight) || 0;
        const left = title.getBoundingClientRect().left - padding;
        return new DOMRect(left, box.top, box.right - left, box.height);
      },
    };
  }
  if (dom && table) {
    return {
      getBoundingClientRect: () => {
        const box = dom.getBoundingClientRect();
        const left = box.left + Number.parseFloat(getComputedStyle(dom).paddingLeft);
        return new DOMRect(left, box.top, box.right - left, box.height);
      },
    };
  }
  const list = dom?.tagName === "LI" ? dom.parentElement : null;
  if (!dom || !list || list.dataset.type === "taskList") return null;
  return {
    getBoundingClientRect: () => {
      const item = dom.getBoundingClientRect();
      const left = list.getBoundingClientRect().left;
      return new DOMRect(left, item.top, item.right - left, item.height);
    },
  };
}

const GRIP_HINTS: readonly HandleHint[] = [
  { action: "Drag", result: "to move" },
  { action: "Click", result: "to open menu" },
];

const addHints = (): readonly HandleHint[] => [
  { action: "Click", result: "to add below" },
  { action: isMacOS() ? "Option-click" : "Alt-click", result: "to add a block above" },
];

// The handle sits at the block's top-left corner; as tall as the block's first line, its content is
// centred on that line (a heading's is taller than a paragraph's).
type BlockDragHandleProps = {
  editor: Editor;
  content: NonNullable<LydieEditorProps["dragHandle"]>;
  addButton: ReactNode;
  renderMenu: LydieEditorProps["renderBlockMenu"];
  renderHint: LydieEditorProps["renderHandleHint"];
  chunk: DragHandleModule;
};

function BlockDragHandle({
  editor,
  content,
  addButton,
  renderMenu,
  renderHint,
  chunk: { DragHandle },
}: BlockDragHandleProps) {
  const [state, setState] = useState<HandleState | null>(null);
  // Set in onNodeChange, which TipTap calls right before it positions the handle.
  const target = useRef<Element | null>(null);
  // The block the handle is on, for the menu.
  const hovered = useRef<{ node: ProseMirrorNode; pos: number } | null>(null);
  const [menu, setMenu] = useState<BlockMenuProps | null>(null);
  // The menu locks the handle on its block; a handle that goes while it is open (the editor
  // turned read-only) unlocks it, or the handle would stay frozen on that block.
  const menuShown = menu !== null;
  useEffect(() => {
    if (!menuShown) return;
    return () => {
      if (!editor.isDestroyed)
        editor.view.dispatch(editor.state.tr.setMeta("hideDragHandle", true));
    };
  }, [menuShown, editor]);
  const addBlock = (above: boolean) => {
    const at = hovered.current;
    if (!at || !editor.isEditable || editor.state.doc.nodeAt(at.pos) !== at.node) return;
    const tr = addBlockAt(editor.state, at.pos, above ? "before" : "after");
    if (!tr) return;
    editor.view.dispatch(tr);
    editor.view.focus();
  };
  // A click (not a drag) on the grip: the block is selected, as in Notion, and the handle stays
  // on it until the menu closes.
  const openMenu = (trigger: HTMLElement) => {
    const at = hovered.current;
    if (!renderMenu || !at || !editor.isEditable) return;
    if (editor.state.doc.nodeAt(at.pos) !== at.node) return;
    const model = blockMenuFor(editor, at.pos);
    if (!model) return;
    // The plugin's own meta: the React handle does not register the extension's lock commands.
    editor.view.dispatch(
      editor.state.tr
        .setSelection(NodeSelection.create(editor.state.doc, at.pos))
        .setMeta("lockDragHandle", true),
    );
    const close = () => {
      setMenu(null);
      if (editor.isDestroyed) return;
      // hideDragHandle unlocks too.
      editor.view.dispatch(editor.state.tr.setMeta("hideDragHandle", true));
    };
    setMenu({
      ...model,
      trigger,
      // An action closes the menu first: it may move or remove the block under the handle.
      turnInto: model.turnInto.map((item) => ({
        ...item,
        onAction: () => {
          close();
          item.onAction();
        },
      })),
      align: model.align.map((item) => ({
        ...item,
        onAction: () => {
          close();
          item.onAction();
        },
      })),
      actions: model.actions.map((action) => ({
        ...action,
        onAction: () => {
          close();
          action.onAction();
        },
      })),
      onClose: () => {
        close();
        if (!editor.isDestroyed) editor.commands.focus();
      },
    });
  };
  // The block last measured: TipTap calls onNodeChange again on every change to the document
  // while the handle is on a block (a collaborator typing), and reading its style forces a style
  // recalculation each time.
  const measured = useRef<{ dom: Element; state: HandleState } | null>(null);
  // On the document, bubbling so it runs after TipTap's listener on the handle and takes over its
  // drag: the handle's block, or the selected blocks it is among. Capturing to see the selection
  // before TipTap replaces it. The handle lives beside the ProseMirror root, not inside it.
  useEffect(() => {
    const fromHandle = (event: DragEvent) => {
      if (editor.isDestroyed || !(event.target instanceof Element)) return false;
      const handle = event.target.closest(".drag-handle");
      return Boolean(handle && editor.view.dom.parentElement?.contains(handle));
    };
    let before: Selection | null = null;
    const onCapture = (event: DragEvent) => {
      before = fromHandle(event) ? editor.state.selection : null;
    };
    const onDragStart = (event: DragEvent) => {
      const selection = before;
      before = null;
      // Without `dragging`, TipTap found nothing to drag.
      if (!fromHandle(event) || !editor.view.dragging) return;
      const at = hovered.current;
      const { doc } = editor.state;
      if (!at || doc.nodeAt(at.pos) !== at.node) return;
      const blocks = selection?.$from.doc === doc ? selectedBlocksAt(doc, selection, at.pos) : null;
      startBlockDrag(editor, event, blocks ?? { from: at.pos, to: at.pos + at.node.nodeSize });
    };
    document.addEventListener("dragstart", onCapture, true);
    document.addEventListener("dragstart", onDragStart);
    return () => {
      document.removeEventListener("dragstart", onCapture, true);
      document.removeEventListener("dragstart", onDragStart);
    };
  }, [editor]);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // useEditor destroys its first editor when its own effect, which runs after ours, comes later
    // than a tick (a slow first render), and hands out a new one. A destroyed editor still takes
    // plugins but never gives them back, so StrictMode's second run would add a duplicate.
    if (editor.isDestroyed) return;
    const plugin = dragHandlePointer({
      handle: () => row.current?.parentElement ?? null,
      block: () => target.current,
    });
    editor.registerPlugin(plugin, (added, plugins) => [added, ...plugins]);
    return () => {
      if (!editor.isDestroyed) editor.unregisterPlugin(dragHandlePointerKey);
    };
  }, [editor]);
  const height = state?.lineHeight;
  const hinted = (trigger: ReactElement, hints: readonly HandleHint[]) =>
    renderHint ? renderHint({ trigger, hints }) : trigger;
  const grip = (
    <div
      className="flex items-center"
      style={{ height }}
      {...(renderMenu
        ? {
            role: "button",
            // Shown on hover only; the keyboard has the same actions as shortcuts.
            tabIndex: -1,
            "aria-label": "Block options",
            "aria-haspopup": "menu" as const,
            onClick: (event: ReactMouseEvent<HTMLElement>) => openMenu(event.currentTarget),
            onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              openMenu(event.currentTarget);
            },
          }
        : {})}
    >
      {typeof content === "function" ? content(state?.block ?? null) : content}
    </div>
  );
  const add = addButton ? (
    <button
      type="button"
      tabIndex={-1}
      aria-label="Add block"
      className="flex items-center"
      style={{ height }}
      // The handle is draggable: a press on the `+` must not start a drag, nor take the focus
      // from the text.
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => addBlock(event.altKey)}
    >
      {addButton}
    </button>
  ) : null;
  return (
    <DragHandle
      editor={editor}
      pluginKey={dragHandleKey}
      nested={DRAG_HANDLE_NESTED}
      computePositionConfig={HANDLE_POSITION}
      getReferencedVirtualElement={() => handleAnchor(target.current)}
      // TipTap hides the handle when a drag ends, but the drop's own transaction has already
      // re-targeted it to whatever block now sits at the dragged block's old position, and a hover
      // only shows the handle for a block other than its target: hovering that block first after a
      // drop left the handle hidden (LYD-354). Forgetting the target makes the next hover show it.
      onElementDragEnd={() => {
        if (!editor.isDestroyed)
          editor.view.dispatch(editor.state.tr.setMeta("hideDragHandle", true));
      }}
      onNodeChange={({ node, pos }) => {
        // Called on every edit while the handle shows. A null node (pointer left) keeps the last
        // block, so the handle does not change while it hides.
        if (!node) return;
        hovered.current = { node, pos };
        const nodeDom = editor.view.nodeDOM(pos);
        const dom = nodeDom instanceof Element ? nodeDom : null;
        target.current = dom;
        const block = blockOf(node);
        const last = measured.current;
        // The same element as the same kind of block: its line height has not changed.
        const same = last?.state.block;
        if (dom && last?.dom === dom && same?.type === block.type && same.label === block.label) {
          return;
        }
        const next = { block, lineHeight: lineHeightOf(dom) };
        measured.current = dom ? { dom, state: next } : null;
        setState((prev) =>
          prev &&
          prev.block.type === next.block.type &&
          prev.block.label === next.block.label &&
          prev.lineHeight === next.lineHeight
            ? prev
            : next,
        );
      }}
    >
      <div ref={row} className="flex items-start gap-0.5">
        {add && hinted(add, addHints())}
        {renderMenu ? hinted(grip, GRIP_HINTS) : grip}
      </div>
      {menu && renderMenu?.(menu)}
    </DragHandle>
  );
}

// Content from outside replaces only the blocks that differ, so the selection, the undo history
// and the node views of the rest stay. Not an edit: no undo step, no update event.
function replaceContent(editor: Editor, content: JSONContent, atStart: boolean) {
  let next: ProseMirrorNode;
  try {
    next = editor.schema.nodeFromJSON(content);
  } catch {
    editor.commands.setContent(content, { emitUpdate: false });
    return;
  }
  const current = editor.state.doc;
  const start = current.content.findDiffStart(next.content);
  const tr = editor.state.tr;
  if (start !== null) {
    let { a, b } = current.content.findDiffEnd(next.content)!;
    const overlap = start - Math.min(a, b);
    if (overlap > 0) {
      a += overlap;
      b += overlap;
    }
    tr.replace(start, a, next.slice(start, b));
  }
  if (atStart) tr.setSelection(TextSelection.atStart(tr.doc));
  if (!tr.docChanged && !atStart) return;
  editor.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true));
}

// A collaborative document (a Y.Doc) needs the Yjs binding, loaded on first use: until it is in,
// an empty placeholder stands in (collab documents load asynchronously anyway). A failed load
// offers to try again.
export function LydieEditor(props: LydieEditorProps) {
  const collaborative = Boolean(props.collab?.ydoc);
  const binding = useSyncExternalStore(collaborationChunk.subscribe, collaborationChunk.get);
  useEffect(() => {
    if (collaborative && collaborationChunk.get().status === "idle")
      collaborationChunk.load().catch(noop);
  }, [collaborative]);
  if (collaborative && binding.status === "failed")
    return (
      <div role="alert" data-editor-load-failed="" className="py-4 text-sm text-gray-500">
        The editor could not load.{" "}
        <button
          type="button"
          className="underline"
          onClick={() => void collaborationChunk.load().catch(noop)}
        >
          Try again
        </button>
      </div>
    );
  if (collaborative && binding.status !== "ready")
    return <div aria-busy="true" data-editor-loading="" />;
  return <EditorWithContent {...props} />;
}

function EditorWithContent(props: LydieEditorProps) {
  const {
    content,
    autofocus = false,
    fullWidth = false,
    className,
    bubbleMenu,
    dragHandle,
  } = props;

  // Callbacks change on every render; the extensions read the latest ones through this, so the
  // editor is only rebuilt when the Yjs document changes.
  const [latest] = useState(() => createLatest(props));
  useLayoutEffect(() => {
    latest.set(props);
  });

  // One function for the menu's lifetime (it is registered once); `bubbleMenuWhenReadOnly` may
  // change later, when the person's access is known.
  const [showBubble] = useState(
    () => (bubble: BubbleProps) =>
      shouldShowBubble(bubble, latest.get().bubbleMenuWhenReadOnly ?? false),
  );

  const [slashStore] = useState(() => createSuggestionStore<SlashCommandItem>());
  const [wikiStore] = useState(() => createSuggestionStore<WikiLinkSuggestion>());
  const [pageStore] = useState(() => createSuggestionStore<WikiLinkSuggestion>());
  const lastContent = useRef<JSONContent | undefined>(content);

  const { undoName } = props;
  const ydoc = props.collab?.ydoc;
  const awareness = props.collab?.awareness;
  const editable = (props.editable ?? true) && !props.collab?.readOnly;

  const [extensionsFor] = useState(() => lastByKey<AnyExtension[]>());
  const extensions = extensionsFor([ydoc, awareness], () =>
    buildExtensions(latest, slashStore, wikiStore, pageStore, {
      collab: props.collab,
      placeholder: props.placeholder,
      hasSlashItems: props.slashItems !== undefined,
      hasSearch: props.searchDocuments !== undefined,
      hasCreatePage: props.createSubPage !== undefined,
      hasOpenLink: props.onOpenLink !== undefined,
      hasEmbed: props.renderEmbed !== undefined,
      extensions: props.extensions,
    }),
  );

  // The view starts empty and gets the content once TipTap has installed the node views (its
  // EditorContent sets them after mount, and ProseMirror redraws the whole document when node
  // views change): a long document is rendered once instead of twice.
  const editor = useEditor(
    {
      extensions,
      content: undefined,
      editable,
      autofocus,
      editorProps: {
        // A function so ProseMirror re-reads it on each update. `data-block-labels` tells
        // editor-content.css that the drag handle shows heading levels, so it drops its own label.
        attributes: () => ({
          class: "editor-content w-full grow pb-8 outline-none",
          "data-doc-content": "",
          ...(props["aria-label"] ? { "aria-label": props["aria-label"] } : {}),
          ...(typeof latest.get().dragHandle === "function" ? { "data-block-labels": "" } : {}),
        }),
      },
      onUpdate: ({ editor }) => {
        // Serialising a long document on every keystroke is costly; skip it when nobody listens.
        if (!latest.get().onUpdate) return;
        const json = editor.getJSON();
        lastContent.current = json;
        latest.get().onUpdate?.(json, editor);
      },
    },
    [ydoc, awareness],
  );

  // Runs after EditorContent's mount (children first) and before the host's onCreate (a passive
  // effect): not an edit, so no undo step and no update event.
  const filled = useRef<Editor | null>(null);
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || ydoc || filled.current === editor) return;
    filled.current = editor;
    if (content !== undefined) replaceContent(editor, content, true);
    if (undoName) recallUndo(undoName, editor.view);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per editor; later content below
  }, [editor, ydoc]);

  useEffect(() => {
    if (!editor || ydoc || !undoName) return;
    return () => rememberUndo(undoName, editor.state);
  }, [editor, ydoc, undoName]);

  // From an effect rather than TipTap's onCreate, so StrictMode's discarded instance is never
  // handed out.
  useEffect(() => {
    if (editor && !editor.isDestroyed) latest.get().onCreate?.(editor);
  }, [editor, latest]);

  useEffect(() => {
    if (!editor || ydoc || content === undefined || content === lastContent.current) return;
    lastContent.current = content;
    replaceContent(editor, content, false);
    // The page as it was left may come after an older one.
    if (undoName) recallUndo(undoName, editor.view);
  }, [editor, ydoc, content, undoName]);

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false);
  }, [editor, editable]);

  // The `[[` and `+` menus look the same.
  const linkMenu = (menu: SuggestionMenuProps<WikiLinkSuggestion>) =>
    props.renderWikiLinkMenu ? (
      props.renderWikiLinkMenu(menu)
    ) : (
      <DefaultSuggestionList
        {...menu}
        label={(item) => item.title ?? item.target}
        description={(item) => item.description}
        emptyLabel="No matching documents"
      />
    );

  const lineStart = contentLineStart(fullWidth);
  const root = useRef<HTMLDivElement>(null);

  return (
    <LydieEditorSlotsContext.Provider
      value={{
        renderCodeBlockToolbar: props.renderCodeBlockToolbar,
        renderEmbed: props.renderEmbed,
      }}
    >
      {/* Columns down to the ProseMirror root, so it fills whatever height the host gives the
          editor and a click anywhere below the text lands in it. */}
      {/* Relative: the table controls are placed against it. */}
      <div ref={root} className={`relative flex flex-col ${className ?? ""}`} data-lydie-editor="">
        {bubbleMenu && (
          <BubbleMenu
            editor={editor}
            pluginKey={bubbleMenuKey}
            shouldShow={showBubble}
            options={BUBBLE_OPTIONS}
            className="z-40"
          >
            {bubbleMenu(editor)}
          </BubbleMenu>
        )}
        {dragHandle && editable && (
          <LazyBlockDragHandle
            editor={editor}
            content={dragHandle}
            addButton={props.addBlockButton}
            renderMenu={props.renderBlockMenu}
            renderHint={props.renderHandleHint}
          />
        )}
        <EditorContent
          editor={editor}
          // Full width is 100%, not `none`, so blocks can animate between the two widths.
          className={
            fullWidth
              ? "flex grow flex-col [--editor-block-max-width:100%] [--editor-block-padding-x:var(--page-pad,5rem)] [--editor-text-width:none]"
              : "flex grow flex-col"
          }
          style={{ "--editor-content-line-start": lineStart } as CSSProperties}
        />
        <CodeBlockToolbars editor={editor} editable={editable} />
        {editable && (
          <TableControls editor={editor} container={root} renderHandle={props.renderTableHandle} />
        )}
        <SuggestionPopup editor={editor} store={slashStore}>
          {(menu) =>
            props.renderSlashMenu ? (
              props.renderSlashMenu(menu)
            ) : (
              <DefaultSuggestionList
                {...menu}
                label={(item) => item.title}
                description={(item) => item.description}
              />
            )
          }
        </SuggestionPopup>
        <SuggestionPopup editor={editor} store={wikiStore}>
          {linkMenu}
        </SuggestionPopup>
        <SuggestionPopup editor={editor} store={pageStore}>
          {linkMenu}
        </SuggestionPopup>
      </div>
    </LydieEditorSlotsContext.Provider>
  );
}
