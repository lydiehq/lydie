// Code block highlighting with lowlight, in place of TipTap's plugin. TipTap's highlights every code
// block in the document again whenever the caret is in one, and guesses the language of each
// unlabelled block with highlightAuto (every grammar in turn): typing in a document with many code
// blocks took hundreds of milliseconds per key. Here only the code blocks a transaction touches are
// highlighted again, results are cached by language and text, and an unlabelled block's language is
// guessed once and again only when typing pauses. So is a long block highlighted: until then its colors move with
// the text.
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Mapping, StepMap } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { createLowlight } from "lowlight";

import { lazyChunk } from "../lazy-chunk";
import { changedTextblocks } from "./changed-ranges";

// v1 loaded every highlight.js grammar (`all`, ~190 languages); `common` (~37) covers what people
// write in notes at a fraction of the weight. Unknown languages keep their name and stay plain.
// The grammars are their own chunk, fetched once an editor shows a code block or the browser is
// idle; code blocks painted before they arrive are highlighted again then.
export const lowlight = createLowlight();

const grammarsChunk = lazyChunk(() =>
  import("./grammars").then(({ grammars }) => {
    lowlight.register(grammars);
  }),
);
const grammarsReady = () => grammarsChunk.get().status === "ready";

// Rejects when the chunk could not be fetched; the next call tries again.
export const loadGrammars = () => grammarsChunk.load();
const startGrammars = () => void grammarsChunk.load().catch(() => {});

// For useSyncExternalStore: the language list changes once, when the grammars load.
export const subscribeGrammars = grammarsChunk.subscribe;
export const grammarsVersion = grammarsReady;

// [start, end, class names] of each highlighted run, as offsets into the block's text.
type Token = readonly [number, number, string];
type Highlight = { language: string | undefined; tokens: readonly Token[] };
type HastNode = {
  type: string;
  value?: string;
  children?: HastNode[];
  properties?: { className?: unknown };
};

function tokensOf(root: { children: unknown[] }): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const walk = (nodes: readonly HastNode[], classes: readonly string[]) => {
    for (const node of nodes) {
      if (node.type === "text") {
        const end = at + (node.value?.length ?? 0);
        if (classes.length && end > at) tokens.push([at, end, classes.join(" ")]);
        at = end;
      } else if (node.children) {
        const own = node.properties?.className;
        walk(node.children, Array.isArray(own) ? [...classes, ...own.map(String)] : classes);
      }
    }
  };
  walk(root.children as HastNode[], []);
  return tokens;
}

// Shared by every editor; big enough that a document replaced whole (a collaborator's change
// arrives that way) finds all its blocks here.
const CACHE_SIZE = 2000;
const cache = new Map<string, Highlight>();

function cached(key: string, compute: () => Highlight): Highlight {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const value = compute();
  cache.set(key, value);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return value;
}

const PLAIN: Highlight = { language: undefined, tokens: [] };

function highlight(language: string, text: string): Highlight {
  if (!grammarsReady() || !lowlight.registered(language)) return PLAIN;
  return cached(`${language}\n${text}`, () => ({
    language,
    tokens: tokensOf(lowlight.highlight(language, text)),
  }));
}

// highlightAuto tries every grammar: run per block when it is first seen and when typing pauses,
// never per key.
function detect(text: string): Highlight {
  if (!grammarsReady()) return PLAIN;
  return cached(`\n${text}`, () => {
    // Its start says enough of a long one.
    const root = lowlight.highlightAuto(text.slice(0, LONG_BLOCK));
    const language = root.data?.language;
    if (text.length <= LONG_BLOCK || !language) return { language, tokens: tokensOf(root) };
    return highlight(language, text);
  });
}

// What is remembered of a code block between transactions (the spec of a node decoration that is
// never drawn). `guess` is set for an unlabelled block: the language guessed for it, and whether
// its text changed since.
// `late`: a long block that was edited since it was highlighted.
type BlockSpec = {
  codeBlock: true;
  guess?: { language: string | undefined; stale: boolean };
  late?: true;
};

export type CodeHighlightState = {
  decorations: DecorationSet;
  blocks: DecorationSet;
  // Some unlabelled block has changed since its language was guessed.
  stale: boolean;
  // Some long block has changed since it was highlighted.
  late: boolean;
};

// From here on (characters, some 30 lines) highlighting a block and drawing it takes longer than a key may.
export const LONG_BLOCK = 2000;

export const codeHighlightKey = new PluginKey<CodeHighlightState>("codeHighlight");

type Built = { decorations: Decoration[]; block: Decoration };

// `previous` is what was remembered of the block before it was edited: an unlabelled block keeps
// the language guessed then until typing pauses. Without it (a new block, a language removed) the
// language is guessed now.
function buildBlock(node: ProseMirrorNode, pos: number, previous: BlockSpec | undefined): Built {
  const text = node.textContent;
  const language = node.attrs.language as string | null;
  let result: Highlight;
  let spec: BlockSpec;
  if (language) {
    result = highlight(language, text);
    spec = { codeBlock: true };
  } else if (previous?.guess) {
    const guessed = previous.guess.language;
    result = guessed ? highlight(guessed, text) : PLAIN;
    spec = { codeBlock: true, guess: { language: guessed, stale: true } };
  } else {
    result = detect(text);
    spec = { codeBlock: true, guess: { language: result.language, stale: false } };
  }
  const start = pos + 1;
  return {
    decorations: result.tokens.map(([from, to, className]) =>
      Decoration.inline(start + from, start + to, { class: className }),
    ),
    block: Decoration.node(pos, pos + node.nodeSize, {}, spec),
  };
}

export function buildCodeHighlight(doc: ProseMirrorNode, name: string): CodeHighlightState {
  const decorations: Decoration[] = [];
  const blocks: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === name) {
      const built = buildBlock(node, pos, undefined);
      decorations.push(...built.decorations);
      blocks.push(built.block);
    }
    return !node.isTextblock;
  });
  return {
    decorations: DecorationSet.create(doc, decorations),
    blocks: DecorationSet.create(doc, blocks),
    stale: false,
    late: false,
  };
}

// `DecorationSet.remove` compares each with every other: 0.1 s for a block of 300 lines. What is in text that was
// replaced goes in one pass.
function without(set: DecorationSet, doc: ProseMirrorNode, from: number, to: number) {
  if (!set.find(from, to).length) return set;
  const mapped = set.map(new Mapping([new StepMap([from, to - from, to - from])]), doc);
  // Those that reach out of it are only cut short.
  return mapped.remove(mapped.find(from, to));
}

function blockEntries(blocks: DecorationSet, from: number, to: number) {
  return blocks.find(from, to).filter((d) => d.from >= from && d.to <= to);
}

// The textblocks a transaction touched lose their highlighting, and the code blocks among them are
// highlighted again. Everything else is only mapped.
export function applyCodeHighlight(
  tr: Transaction,
  value: CodeHighlightState,
  name: string,
): CodeHighlightState {
  const doc = tr.doc;
  let decorations = value.decorations.map(tr.mapping, doc);
  let blocks = value.blocks.map(tr.mapping, doc);
  const removeBlocks: Decoration[] = [];
  const addDecorations: Decoration[] = [];
  const addBlocks: Decoration[] = [];
  for (const { node, pos } of changedTextblocks(tr)) {
    const end = pos + node.nodeSize;
    const entries = blockEntries(blocks, pos, end);
    removeBlocks.push(...entries);
    const previous = (entries.find((d) => d.from === pos) ?? entries[0])?.spec as
      BlockSpec | undefined;
    const isCode = node.type.name === name;
    if (isCode && previous && node.content.size >= LONG_BLOCK && !isRelabelled(tr, pos)) {
      const guess = previous.guess && { ...previous.guess, stale: true };
      addBlocks.push(Decoration.node(pos, end, {}, { ...previous, guess, late: true }));
      continue;
    }
    decorations = without(decorations, doc, pos + 1, end - 1);
    if (!isCode) continue;
    const built = buildBlock(node, pos, previous);
    addDecorations.push(...built.decorations);
    addBlocks.push(built.block);
  }
  // Read before add/remove: they null the entries of the array they are given that belong inside
  // a child node (a code block in a callout, a list, a blockquote), so it is not usable after.
  const stale = value.stale || addBlocks.some((d) => (d.spec as BlockSpec).guess?.stale === true);
  // In document order, as changedTextblocks gives them: DecorationSet#add walks the document once
  // and drops node decorations that come out of order.
  const late = value.late || addBlocks.some((d) => (d.spec as BlockSpec).late);
  if (addDecorations.length) decorations = decorations.add(doc, addDecorations);
  if (removeBlocks.length) blocks = blocks.remove(removeBlocks);
  if (addBlocks.length) blocks = blocks.add(doc, addBlocks);
  return { decorations, blocks, stale, late };
}

// Whether the block's language may be another one now: its colors are then wrong, and not only behind.
function isRelabelled(tr: Transaction, pos: number): boolean {
  const before = tr.before.resolve(tr.mapping.invert().map(pos + 1, -1)).parent;
  return before.attrs.language !== tr.doc.nodeAt(pos)!.attrs.language;
}

// Highlights the long blocks edited since they were (`late`), or guesses the language of every unlabelled block
// edited since the last guess.
function catchUp(
  state: EditorState,
  value: CodeHighlightState,
  what: "late" | "guess",
): CodeHighlightState {
  const behind = value.blocks.find(undefined, undefined, (spec) =>
    what === "late" ? Boolean(spec.late) : (spec as BlockSpec).guess?.stale === true,
  );
  let { decorations, blocks } = value;
  for (const entry of behind) {
    const node = state.doc.nodeAt(entry.from);
    if (!node) continue;
    const previous = what === "late" ? (entry.spec as BlockSpec) : undefined;
    const built = buildBlock(node, entry.from, previous);
    decorations = without(decorations, state.doc, entry.from + 1, entry.to - 1);
    decorations = decorations.add(state.doc, built.decorations);
    blocks = blocks.remove([entry]).add(state.doc, [built.block]);
  }
  if (what === "late") return { decorations, blocks, stale: value.stale, late: false };
  const late = blocks.find(undefined, undefined, (spec) => Boolean(spec.late)).length > 0;
  return { decorations, blocks, stale: false, late };
}

// How long typing must pause before an edited unlabelled block's language is guessed again.
export const GUESS_DELAY = 500;
// And before a long block is highlighted.
export const LATE_DELAY = 150;

const idle = (fn: () => void) =>
  (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback?.(fn) ??
  setTimeout(fn, 1000);

export function codeHighlightPlugin(name: string) {
  return new Plugin<CodeHighlightState>({
    key: codeHighlightKey,
    state: {
      init: (_, { doc }) => buildCodeHighlight(doc, name),
      apply(tr, value, _oldState, newState) {
        const meta = tr.getMeta(codeHighlightKey) as "grammars" | "guess" | "late" | undefined;
        if (meta === "grammars") return buildCodeHighlight(newState.doc, name);
        if (meta) return catchUp(newState, value, meta);
        if (!tr.docChanged) return value;
        return applyCodeHighlight(tr, value, name);
      },
    },
    props: { decorations: (state) => codeHighlightKey.getState(state)?.decorations },
    view(view) {
      const timers: Partial<Record<"late" | "guess", ReturnType<typeof setTimeout>>> = {};
      const later = (what: "late" | "guess", ms: number) => {
        clearTimeout(timers[what]);
        timers[what] = setTimeout(() => {
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(codeHighlightKey, what));
        }, ms);
      };
      let off: (() => void) | undefined;
      if (!grammarsReady())
        off = subscribeGrammars(() => {
          if (!grammarsReady()) return;
          off?.();
          off = undefined;
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(codeHighlightKey, "grammars"));
        });
      const hasCode = (state: EditorState) =>
        codeHighlightKey.getState(state)!.blocks.find().length > 0;
      // A load that failed before is tried again when the next editor opens, not on every edit.
      if (!grammarsReady()) {
        if (hasCode(view.state)) startGrammars();
        else idle(startGrammars);
      }
      return {
        update(view, prevState) {
          const value = codeHighlightKey.getState(view.state)!;
          if (value === codeHighlightKey.getState(prevState)) return;
          if (grammarsChunk.get().status === "idle" && hasCode(view.state)) startGrammars();
          if (value.late) later("late", LATE_DELAY);
          if (value.stale) later("guess", GUESS_DELAY);
        },
        destroy() {
          clearTimeout(timers.late);
          clearTimeout(timers.guess);
          off?.();
        },
      };
    },
  });
}
