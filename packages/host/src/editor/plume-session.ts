// What the native editor (Plume) and the app say to each other about a document, free of React
// Native: Markdown in, ProseMirror JSON to the view, JSON back, Markdown out. The save splices
// into the text the document was loaded from, as the editor in the WebView does.
import { importDoc, parse, save, saveChanges } from "@lydie/markdown";
import type { BlockReplacement, ParseResult } from "@lydie/markdown";

import type { EditorLink } from "./link.ts";

// The nodes the native view draws: today all of Markdown's. A page with a node added to the schema
// since opens read-only. Columns are stacked.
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

// Parsing a long page costs hundreds of milliseconds on a phone. Deciding whether the view draws a
// page and showing it parse the same body, once.
let lastParse: { markdown: string; parsed: ParseResult } | null = null;
function parseOnce(markdown: string): ParseResult {
  if (lastParse?.markdown !== markdown) lastParse = { markdown, parsed: parse(markdown) };
  return lastParse.parsed;
}

// The first kind of node in a page that the view does not draw, or null.
export function undrawnNode(markdown: string): string | null {
  let undrawn: string | null = null;
  parseOnce(markdown).doc.descendants((node) => {
    if (!undrawn && !DRAWN.has(node.type.name)) undrawn = node.type.name;
    return undrawn === null;
  });
  return undrawn;
}

type Node = ReturnType<typeof importDoc>;

type Open = {
  docId: string;
  // The parse of the text last written, which a save splices into.
  original: ParseResult;
  // The document as the engine had it at the last save (or when it was opened): what the
  // engine's `changes()` are relative to.
  doc: Node;
  // Bodies this session loaded or reported lately: the app hands each save back, possibly after
  // a newer one went out, and taking it would undo what was typed since.
  ours: string[];
};

export type PlumeDocument = { id: string; json: string };
// What the view reports to save: `Session.changes()` as JSON, "null" for none.
export type PlumeChanges = { id: string; changes: string };
export type Saved = { markdown: string; revision: number } | null;

// Kept edits the schema cannot take (what made their save fail) leave the body's document as the
// baseline; their next save goes the whole document's way.
function importKept(kept: string, original: ParseResult): Node {
  try {
    return importDoc(JSON.parse(kept) as { type: string });
  } catch {
    return original.doc;
  }
}

// Documents whose last edits could not be saved, by id, kept while the app runs: opening one again
// shows those edits, still unsaved, rather than the body the app has, as the WebView's
// document-session does.
const unsaved = new Map<string, string>();

export function createPlumeSession() {
  let current: Open | null = null;
  let revision = 0;
  const json = (parsed: ParseResult) => JSON.stringify(parsed.doc.toJSON());

  const commit = (open: Open, source: string, parse: ParseResult, doc: Node): Saved => {
    unsaved.delete(open.docId);
    const changed = source !== open.original.source;
    open.original = parse;
    open.doc = doc;
    if (!changed) return null;
    open.ours = [...open.ours.slice(-9), source];
    return { markdown: source, revision: ++revision };
  };

  return {
    // The document to show for this body, or null when the view already has it.
    show(docId: string, markdown: string): PlumeDocument | null {
      if (this.isShown(docId, markdown)) return null;
      this.opened(docId, markdown);
      return this.documentFor(docId, markdown);
    },
    // Whether the view already has this body: the one it opened, or one this session reported.
    isShown(docId: string, markdown: string): boolean {
      return current?.docId === docId && current.ours.includes(markdown);
    },
    // The document to give the view for a body (the edits kept from a failed save, if any).
    documentFor(docId: string, markdown: string): PlumeDocument {
      return { id: docId, json: unsaved.get(docId) ?? json(parseOnce(markdown)) };
    },
    // The view now shows this body, in a new engine session: changes are relative to what it
    // was sent, and saves splice into the body.
    opened(docId: string, markdown: string) {
      const original = parseOnce(markdown);
      const kept = unsaved.get(docId);
      current = {
        docId,
        original,
        doc: kept === undefined ? original.doc : importKept(kept, original),
        ours: [markdown],
      };
    },
    // The unsaved edits shown for `docId`, to try saving again.
    kept(docId: string): PlumeDocument | null {
      const kept = unsaved.get(docId);
      return kept === undefined ? null : { id: docId, json: kept };
    },
    // The view's changes, saved with `saveChanges`: the new Markdown, null when nothing changed,
    // or "whole" when they did not fit what this session has (then `changed` with the whole
    // document). Throws only what saving itself throws.
    changes(docId: string, reported: string): Saved | "whole" {
      if (current?.docId !== docId) return null;
      const found = JSON.parse(reported) as {
        replacements: BlockReplacement[];
        count: number;
      } | null;
      if (!found) return null;
      let result: ReturnType<typeof saveChanges>;
      try {
        result = saveChanges({
          original: current.original,
          doc: current.doc,
          replacements: found.replacements,
        });
      } catch {
        return "whole";
      }
      if (result.doc.childCount !== found.count) return "whole";
      return commit(current, result.source, result.parse, result.doc);
    },
    // The view's whole document, saved. Null when the Markdown is what it was.
    changed(docId: string, document: string): Saved {
      if (current?.docId !== docId) return null;
      let saved: ReturnType<typeof save>;
      let doc: Node;
      try {
        doc = importDoc(JSON.parse(document) as { type: string });
        saved = save({ original: current.original, doc });
      } catch (error) {
        unsaved.set(docId, document);
        throw error;
      }
      return commit(current, saved.source, saved.parse, doc);
    },
  };
}

export type PlumeSession = ReturnType<typeof createPlumeSession>;

const why = (error: unknown) =>
  `Could not save: ${error instanceof Error ? error.message : String(error)}`;

// What the view reported, saved: the new Markdown, null when it did not change, or why it could
// not be saved (the edits are then kept, see `unsaved`). `whole` asks the view for its whole
// document, for changes that did not fit. Outside the component, so its try/catch does not keep
// the React Compiler from compiling it.
export async function saveReported(
  session: PlumeSession,
  reported: PlumeChanges,
  whole: () => Promise<PlumeDocument | null>,
): Promise<{ saved: Saved; whole: boolean } | { error: string }> {
  let step: Saved | "whole";
  try {
    step = session.changes(reported.id, reported.changes);
  } catch (error) {
    return { error: why(error) };
  }
  if (step !== "whole") return { saved: step, whole: false };
  const document = await whole();
  if (!document) return { error: why("the view did not give its document") };
  try {
    return { saved: session.changed(document.id, document.json), whole: true };
  } catch (error) {
    return { error: why(error) };
  }
}

// A whole document saved: edits kept from a failed save, shown again.
export function saveDocument(
  session: PlumeSession,
  document: PlumeDocument,
): { saved: Saved } | { error: string } {
  try {
    return { saved: session.changed(document.id, document.json) };
  } catch (error) {
    return { error: why(error) };
  }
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

export type EditorFormatState = {
  docId: string;
  focused: boolean;
  marks: string[];
  // The block the selection is in, by the names of the block commands; also "paragraph",
  // "heading4", "callout", "toggle", …
  block: string;
  hasSelection: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canIndent: boolean;
  canOutdent: boolean;
};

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
