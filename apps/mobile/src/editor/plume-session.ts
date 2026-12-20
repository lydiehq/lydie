// What the native editor (Plume) and the app say to each other about a document, free of React
// Native: Markdown in, ProseMirror JSON to the view, JSON back, Markdown out. The save splices
// into the text the document was loaded from, as the editor in the WebView does.
import { parse, save } from "@lydie/markdown";
import type { ParseResult } from "@lydie/markdown";

import type { EditorFormatState, EditorLink } from "./protocol";

// The nodes the native view draws. A page with any other node opens in the WebView. Tables are
// drawn but not edited inside; columns are stacked.
const DRAWN = new Set([
  "doc",
  "paragraph",
  "text",
  "heading",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "blockquote",
  "codeBlock",
  "horizontalRule",
  "hardBreak",
  "image",
  "table",
  "tableRow",
  "tableHeader",
  "tableCell",
  "callout",
  "wikiLink",
  "embed",
  "mathInline",
  "mathBlock",
  "footnoteReference",
  "footnoteDefinition",
  "directive",
  "columnList",
  "column",
  "rawBlock",
  "rawInline",
]);

// Parsing a long page costs hundreds of milliseconds on Hermes. Deciding whether the view draws a
// page and showing it parse the same body, once.
let lastParse: { markdown: string; parsed: ParseResult } | null = null;
function parseOnce(markdown: string): ParseResult {
  if (lastParse?.markdown !== markdown) lastParse = { markdown, parsed: parse(markdown) };
  return lastParse.parsed;
}

export function plumeDraws(markdown: string): boolean {
  let drawn = true;
  parseOnce(markdown).doc.descendants((node) => {
    if (!DRAWN.has(node.type.name)) drawn = false;
    return drawn;
  });
  return drawn;
}

type Open = {
  docId: string;
  parsed: ParseResult;
  // Bodies this session loaded or reported lately: the app hands each save back, possibly after
  // a newer one went out, and taking it would undo what was typed since.
  ours: string[];
};

export type PlumeDocument = { id: string; json: string };

// Documents whose last edits could not be saved, by id, kept while the app runs: opening one again
// shows those edits, still unsaved, rather than the body the app has, as the WebView's
// document-session does.
const unsaved = new Map<string, string>();

export function createPlumeSession() {
  let current: Open | null = null;
  let revision = 0;
  const json = (parsed: ParseResult) => JSON.stringify(parsed.doc.toJSON());

  return {
    // The document to show for this body, or null when the view already has it.
    show(docId: string, markdown: string): PlumeDocument | null {
      if (current?.docId === docId && current.ours.includes(markdown)) return null;
      const parsed = parseOnce(markdown);
      current = { docId, parsed, ours: [markdown] };
      return { id: docId, json: unsaved.get(docId) ?? json(parsed) };
    },
    // The unsaved edits shown for `docId`, to try saving again.
    kept(docId: string): PlumeDocument | null {
      const kept = unsaved.get(docId);
      return kept === undefined ? null : { id: docId, json: kept };
    },
    // The view's document changed. Null when the Markdown is what it was.
    changed(docId: string, document: string): { markdown: string; revision: number } | null {
      if (current?.docId !== docId) return null;
      let saved: ReturnType<typeof save>;
      try {
        saved = save({ original: current.parsed, doc: JSON.parse(document) as { type: string } });
      } catch (error) {
        unsaved.set(docId, document);
        throw error;
      }
      unsaved.delete(docId);
      if (saved.source === current.parsed.source) return null;
      current.parsed = saved.parse;
      current.ours = [...current.ours.slice(-9), saved.source];
      return { markdown: saved.source, revision: ++revision };
    },
  };
}

export type PlumeState = {
  id: string;
  focused: boolean;
  hasSelection: boolean;
  marks: string[];
  block: string;
  level: number;
  containers: string[];
  canUndo: boolean;
  canRedo: boolean;
  canIndent: boolean;
  canOutdent: boolean;
};

const WRAPPERS = ["taskList", "orderedList", "bulletList", "blockquote"];

// The toolbar's idea of the block: the innermost list or quote the caret is in, else the block.
export function toFormatState(state: PlumeState): EditorFormatState {
  const wrapper = [...state.containers].reverse().find((name) => WRAPPERS.includes(name));
  const block = state.block === "heading" ? `heading${state.level}` : state.block;
  return {
    docId: state.id,
    focused: state.focused,
    marks: state.marks,
    block: wrapper ?? (block || "paragraph"),
    hasSelection: state.hasSelection,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    canIndent: state.canIndent,
    canOutdent: state.canOutdent,
  };
}

// A toolbar command as the engine's command and its arguments.
export function toPlumeCommand(command: string): { name: string; args: { level: number } | null } {
  const heading = /^heading([1-6])$/.exec(command);
  return heading
    ? { name: "heading", args: { level: Number(heading[1]) } }
    : { name: command, args: null };
}

// A tapped object or link mark, as the link the app opens.
export function toEditorLink(type: string, attrs: Record<string, unknown>): EditorLink | null {
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  if (type === "link") {
    const href = text(attrs.href);
    return href ? { kind: "href", href } : null;
  }
  if (type !== "wikiLink" && type !== "embed") return null;
  return {
    kind: type === "wikiLink" ? "wiki" : "embed",
    target: text(attrs.target) ?? "",
    heading: text(attrs.heading),
    blockId: text(attrs.blockId),
  };
}
