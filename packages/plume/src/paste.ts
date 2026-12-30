import { Fragment, Mark, Slice } from "prosemirror-model";
import type { ContentMatch, Node as PMNode, NodeType, Schema } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

// Plain text as prosemirror-view pastes it by default: a paragraph per line, blank lines
// dropped, in the marks at the caret; in code, the text as it is.
export function pasteText(state: EditorState, text: string): Transaction | null {
  if (!text) return null;
  const { schema } = state;
  const { $from } = state.selection;
  const textblock = schema.topNodeType.contentMatch.defaultType;
  if ($from.parent.type.spec.code || !textblock?.isTextblock) {
    return state.tr.insertText(text.replace(/\r\n?/g, "\n"));
  }
  const marks = $from.marks();
  const lines = text.split(/(?:\r\n?|\n)+/);
  const blocks = lines.map((line) =>
    textblock.create(null, line ? schema.text(line, marks) : null),
  );
  return state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1));
}

// A copied slice as prosemirror-view puts it in: a node that is whole goes beside the text it is
// at the edge of, without splitting off an empty block.
export function pasteSlice(state: EditorState, slice: Slice): Transaction {
  const { content, openStart, openEnd } = slice;
  const single = !openStart && !openEnd && content.childCount === 1;
  return single
    ? state.tr.replaceSelectionWith(content.firstChild!, false)
    : state.tr.replaceSelection(slice);
}

type JSONNode = {
  type?: unknown;
  text?: unknown;
  attrs?: unknown;
  content?: unknown;
  marks?: unknown;
};
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// ProseMirror content from a clipboard (a slice's JSON, or a list of nodes), which another app or
// another version may have written. What the schema does not allow is put right the way a browser's
// clipboard is read (prosemirror-model's DOMParser): a node nobody knows leaves its
// content; one with no place in its parent goes after it; one that needs a wrapper or a sibling gets it; a mark that is not allowed goes. Null
// when nothing is left.
export function readFragment(schema: Schema, json: unknown): Slice | null {
  const from = isObject(json) && "content" in json ? json : { content: json };
  const depth = (value: unknown) =>
    Number.isInteger(value) && Number(value) > 0 ? Number(value) : 0;
  let [openStart, openEnd] = [depth(from.openStart), depth(from.openEnd)];
  let content = Fragment.empty;
  // Again until it stays: a node that left its parent is no longer as deep as it was cut open for.
  for (let read = from.content, rounds = 0; rounds < 5; rounds++) {
    const next = Fragment.from(nodesOf(schema, read, openStart, openEnd));
    openStart = Math.min(openStart, openable(next, "firstChild"));
    openEnd = Math.min(openEnd, openable(next, "lastChild"));
    if (rounds > 0 && next.eq(content)) break;
    content = next;
    read = content.toJSON();
  }
  return content.childCount ? new Slice(content, openStart, openEnd) : null;
}

// Whether what a change put into the document fits the schema.
export function leavesValid({ before, doc }: Transaction): boolean {
  if (!doc.type.validContent(doc.content)) return false;
  const old = new Set(before.content.content);
  try {
    for (const child of doc.content.content) if (!old.has(child)) child.check();
    return true;
  } catch {
    return false;
  }
}

function openable(content: Fragment, side: "firstChild" | "lastChild"): number {
  let depth = 0;
  for (let node = content[side]; node && !node.isLeaf; node = node[side]) depth++;
  return depth;
}

function nodesOf(schema: Schema, json: unknown, openStart: number, openEnd: number): PMNode[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((each: unknown, index) =>
    isObject(each)
      ? nodeOf(schema, each, index === 0 ? openStart : 0, index === json.length - 1 ? openEnd : 0)
      : [],
  );
}

function nodeOf(schema: Schema, json: JSONNode, openStart: number, openEnd: number): PMNode[] {
  const marks = marksOf(schema, json.marks);
  if (json.type === "text")
    return typeof json.text === "string" && json.text ? [schema.text(json.text, marks)] : [];
  const children = nodesOf(schema, json.content, openStart - 1, openEnd - 1);
  const type = typeof json.type === "string" ? schema.nodes[json.type] : undefined;
  if (!type || type === schema.topNodeType) return children;
  // A container cut open where it holds nothing would stay empty.
  const cut = type.isTextblock || children.length > 0;
  const made = contentOf(type, children, cut && openStart > 0, cut && openEnd > 0);
  if (!made) return children;
  try {
    const attrs = isObject(json.attrs) ? json.attrs : null;
    return [type.create(attrs, made.content, marks), ...made.after];
  } catch {
    // An attribute it must have is missing.
    return children;
  }
}

function marksOf(schema: Schema, json: unknown): readonly Mark[] {
  if (!Array.isArray(json)) return Mark.none;
  let set: readonly Mark[] = Mark.none;
  for (const each of json as unknown[]) {
    const name = isObject(each) ? each.type : null;
    const type = typeof name === "string" ? schema.marks[name] : undefined;
    if (!type) continue;
    try {
      const attrs = (each as JSONNode).attrs;
      set = type.create(isObject(attrs) ? attrs : null).addToSet(set);
    } catch {}
  }
  return set;
}

// Every place in a type's content that something can go on from.
function placesIn(type: NodeType): ContentMatch[] {
  const found = [type.contentMatch];
  for (const match of found)
    for (let edge = 0; edge < match.edgeCount; edge++) {
      const { next } = match.edge(edge);
      if (!found.includes(next)) found.push(next);
    }
  return found;
}

// `children` as the content of a node of the type: as they are when they fit, where an open side may
// be cut off anywhere; null when they cannot be made to.
function contentOf(
  type: NodeType,
  children: PMNode[],
  openStart: boolean,
  openEnd: boolean,
): { content: Fragment; after: PMNode[] } | null {
  const marked = children.map((child) => child.mark(type.allowedMarks(child.marks)));
  const own = Fragment.from(marked);
  for (const place of openStart ? placesIn(type) : [type.contentMatch]) {
    const end = place.matchFragment(own);
    if (end && (openEnd || end.validEnd)) return { content: own, after: [] };
  }
  let match = type.contentMatch;
  const placed: PMNode[] = [];
  // The wrappers the last child needed, which the next one goes into if it can.
  let within: NodeType | null = null;
  const place = (child: PMNode): boolean => {
    const last = placed.at(-1);
    if (within && last?.type === within) {
      const joined = contentOf(within, [...last.content.content, child], false, false);
      if (joined && !joined.after.length && !match.matchType(child.type)) {
        placed[placed.length - 1] = last.copy(joined.content);
        return true;
      }
    }
    const before = match.matchType(child.type)
      ? Fragment.empty
      : match.fillBefore(Fragment.from(child));
    if (before) {
      placed.push(...before.content, child);
      match = match.matchFragment(before)!.matchType(child.type)!;
      within = null;
      return true;
    }
    const wrappers = match.findWrapping(child.type);
    const outer = wrappers?.[0];
    if (!wrappers || !outer) return false;
    const wrapped = wrappers.reduceRight((inner, wrapper) => {
      const content = contentOf(wrapper, [inner], false, false);
      return wrapper.create(null, content?.content ?? inner);
    }, child);
    placed.push(wrapped);
    match = match.matchType(outer)!;
    within = outer;
    return true;
  };
  let count = 0;
  while (count < children.length && place(marked[count]!)) count++;
  const rest = openEnd ? Fragment.empty : match.fillBefore(Fragment.empty, true);
  return (
    rest && {
      content: Fragment.from([...placed, ...rest.content]),
      after: asBlocks(type.schema, children.slice(count)),
    }
  );
}

// What goes after a block: text and what else is in lines, in a line of its own.
function asBlocks(schema: Schema, nodes: PMNode[]): PMNode[] {
  const line = schema.topNodeType.contentMatch.defaultType;
  const out: PMNode[] = [];
  let inline: PMNode[] = [];
  const flush = () => {
    if (inline.length && line?.isTextblock) out.push(line.create(null, inline));
    inline = [];
  };
  for (const node of nodes) {
    if (node.isInline) inline.push(node);
    else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}
