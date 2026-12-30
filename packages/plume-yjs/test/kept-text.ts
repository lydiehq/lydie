import { expect, test } from "bun:test";

// Someone changes the blocks of a page while someone else types a letter in every other block. What of it is to be
// there in the end is what is there when the letters come first.
import type { EditorState } from "prosemirror-state";
import * as Y from "yjs";

// An editor on a page, by what a person does in it.
export type Person = {
  state(): EditorState;
  // Between two positions; whole blocks when `blocks`.
  select(anchor: number, head: number, blocks?: boolean): void;
  press(key: string): void;
  type(text: string): void;
  paste(text: string): void;
  destroy(): void;
};
export type Open = (doc: Y.Doc) => Person;

// What is done, and where: the line, and how many further on a selection ends.
export type Edit = { kind: string; line: number; past: number; offset: number };
export type Page = { blocks: Block[] };
type Block = { name: string; words?: string; attrs?: Record<string, unknown>; children?: Block[] };

const KEYS: Record<
  string,
  { keys: string[]; at: "start" | "end" | "inside" | "range" | "blocks" }
> = {
  "Backspace at the start": { keys: ["Backspace"], at: "start" },
  "Delete at the end": { keys: ["Delete"], at: "end" },
  Enter: { keys: ["Enter"], at: "inside" },
  "Enter twice": { keys: ["Enter", "Enter"], at: "end" },
  "Tab (sink)": { keys: ["Tab"], at: "inside" },
  "Shift-Tab (lift)": { keys: ["Shift-Tab"], at: "inside" },
  "move up": { keys: ["Mod-Shift-ArrowUp"], at: "inside" },
  "move down": { keys: ["Mod-Shift-ArrowDown"], at: "inside" },
  duplicate: { keys: ["Mod-d"], at: "inside" },
  "delete over a range": { keys: ["Backspace"], at: "range" },
  "delete blocks": { keys: ["Backspace"], at: "blocks" },
  "move blocks up": { keys: ["Mod-Shift-ArrowUp"], at: "blocks" },
  "into a heading": { keys: ["Mod-Alt-1"], at: "inside" },
  "into a bullet list": { keys: ["Mod-Shift-8"], at: "inside" },
  "into a task list": { keys: ["Mod-Shift-9"], at: "inside" },
  "into a quote": { keys: ["Mod-Shift-b"], at: "inside" },
  "a range into a list": { keys: ["Mod-Shift-8"], at: "range" },
};
const TYPED: Record<string, string> = { "typing # ": "# ", "typing - ": "- " };
const PASTED: Record<string, string> = { "paste over": "pasted\n\nand more" };
export const KINDS = [...Object.keys(KEYS), ...Object.keys(TYPED), ...Object.keys(PASTED)];

export function randomly(seed: number) {
  let at = seed >>> 0;
  const below = (limit: number) => {
    at = (Math.imul(at, 1664525) + 1013904223) >>> 0;
    return (at >>> 8) % limit;
  };
  return { below, pick: <T>(some: readonly T[]) => some[below(some.length)]! };
}

export function pageOf(seed: number): Page {
  const { below, pick } = randomly(seed);
  let count = 0;
  const line = (): Block => ({
    name: "paragraph",
    words: pick(["", "", "same", "same", `line ${++count}`, `line ${++count}`]),
  });
  const list = (depth: number): Block => {
    const isTask = below(3) === 0;
    return {
      name: isTask ? "taskList" : pick(["bulletList", "orderedList"]),
      children: Array.from({ length: 1 + below(4) }, () => ({
        name: isTask ? "taskItem" : "listItem",
        ...(isTask && { attrs: { checked: false } }),
        children: depth < 2 && below(4) === 0 ? [line(), list(depth + 1)] : [line()],
      })),
    };
  };
  const block = (): Block => {
    const kind = below(10);
    if (kind < 4) return line();
    if (kind < 8) return list(0);
    if (kind < 9)
      return { name: "blockquote", children: Array.from({ length: 1 + below(3) }, line) };
    return { name: "heading", attrs: { level: 2 }, words: `head ${++count}` };
  };
  return { blocks: [line(), ...Array.from({ length: 1 + below(4) }, block), line()] };
}

function write({ blocks }: Page): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const make = ({ name, words, attrs = {}, children }: Block): Y.XmlElement => {
    const element = new Y.XmlElement(name);
    for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value as string);
    if (children) element.insert(0, children.map(make));
    else if (words) element.insert(0, [new Y.XmlText(words)]);
    return element;
  };
  doc.getXmlFragment("default").insert(0, blocks.map(make));
  return doc;
}

const LINES = new Set(["paragraph", "heading", "codeBlock"]);
export function linesOf(holder: Y.XmlFragment): Y.XmlElement[] {
  return (holder.toArray() as unknown[]).flatMap((child) =>
    !(child instanceof Y.XmlElement) ? [] : LINES.has(child.nodeName) ? [child] : linesOf(child),
  );
}

const letterOf = (index: number) => String.fromCharCode(0x3b1 + index);

function typeLetters(doc: Y.Doc, but: (line: number) => boolean, seed: number) {
  const { below } = randomly(seed);
  doc.transact(() => {
    linesOf(doc.getXmlFragment("default")).forEach((line, index) => {
      const text = line.length ? (line.get(0) as unknown as Y.XmlText) : null;
      const at = text ? below(text.length + 1) : 0;
      if (but(index)) return;
      if (text) text.insert(at, letterOf(index));
      else line.insert(0, [new Y.XmlText(letterOf(index))]);
    });
  });
}

function textblocks(state: EditorState) {
  const found: { start: number; end: number }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.isTextblock) found.push({ start: pos + 1, end: pos + node.nodeSize - 1 });
  });
  return found;
}

function perform(person: Person, { kind, line, past, offset }: Edit) {
  const all = textblocks(person.state());
  const own = all[line]!;
  const inside = Math.min(own.end, own.start + offset);
  const { keys = [], at = "inside" } = KEYS[kind] ?? {};
  const isRange = at === "range" || kind in PASTED;
  if (at === "blocks") person.select(own.start, all[line + past]!.start, true);
  else if (isRange) person.select(own.start, all[line + past]!.end);
  else {
    const caret = at === "start" || kind in TYPED ? own.start : at === "end" ? own.end : inside;
    person.select(caret, caret);
  }
  for (const key of keys) person.press(key);
  if (kind in TYPED) for (const letter of TYPED[kind]!) person.type(letter);
  if (kind in PASTED) person.paste(PASTED[kind]!);
}

// What people write goes through a server, which forgets what is deleted, and with it what arrives in that.
export type Order = "letters first" | "change first" | "change first, kept" | "no server";

const sentBy = (doc: Y.Doc, run: () => void) => {
  const sent: Uint8Array[] = [];
  const keep = (update: Uint8Array, origin: unknown) =>
    void (origin !== RELAY && sent.push(update));
  doc.on("update", keep);
  run();
  return { sent };
};
const RELAY = "relay";

// What a document on the way may forget of what is deleted: not the lines, nor what is in one.
const isForgotten = ({ content, parent }: Y.Item) =>
  !(content instanceof Y.ContentType) && !(parent as Y.XmlText)._item?.deleted;

type Writer = { doc: Y.Doc; sent: Uint8Array[] };

// What each wrote goes to the server in this order, and from there to everyone, until nobody writes any more.
function meet(people: Writer[], start: Uint8Array, order: Order) {
  const server = new Y.Doc(order === "change first, kept" ? { gcFilter: isForgotten } : {});
  Y.applyUpdate(server, start);
  let relayed: Uint8Array[] = [];
  server.on("update", (update: Uint8Array) => relayed.push(update));
  while (people.some(({ sent }) => sent.length)) {
    // All of it is under way before anyone has any of it.
    for (const { sent } of people)
      for (const update of sent.splice(0)) {
        if (order === "no server") relayed.push(update);
        else Y.applyUpdate(server, update);
      }
    const inbox = relayed;
    relayed = [];
    for (const { doc } of people) for (const update of inbox) Y.applyUpdate(doc, update, RELAY);
  }
}

const wordsOf = (doc: Y.Doc) => linesOf(doc.getXmlFragment("default")).map(String).join("\n");

export type Outcome = { expected: number; lost: number[]; twice: number[]; pages: string[] };

export function tryEdit(
  open: Open,
  page: Page,
  edit: Edit,
  seed: number,
  order: Order,
): Outcome | null {
  const run = (isLate: boolean) => {
    const mine = write(page);
    const theirs = new Y.Doc();
    mine.clientID = 7;
    theirs.clientID = seed % 2 ? 3 : 4_000_000_000;
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine));
    const person = open(mine);
    // The lines the change is made in are the person's own.
    const isOwn = (line: number) => line >= edit.line && line <= edit.line + edit.past;
    const letters = sentBy(theirs, () => typeLetters(theirs, isOwn, seed));
    if (!isLate) for (const update of letters.sent.splice(0)) Y.applyUpdate(mine, update, RELAY);
    const before = person.state().doc;
    const change = sentBy(mine, () => perform(person, edit));
    const isDone = !person.state().doc.eq(before);
    const [me, them] = [
      { doc: mine, sent: change.sent },
      { doc: theirs, sent: letters.sent },
    ];
    const started = Y.encodeStateAsUpdate(write(page));
    if (isLate) meet(order.startsWith("change first") ? [me, them] : [them, me], started, order);
    else for (const update of change.sent.splice(0)) Y.applyUpdate(theirs, update, RELAY);
    const pages = [wordsOf(mine), wordsOf(theirs), String(person.state().doc)];
    person.destroy();
    return { isDone, pages };
  };
  const first = run(false);
  const late = run(true);
  if (!first.isDone || !late.isDone) return null;
  const count = linesOf(write(page).getXmlFragment("default")).length;
  const times = (words: string, index: number) => words.split(letterOf(index)).length - 1;
  const outcome: Outcome = {
    expected: 0,
    lost: [],
    twice: [],
    pages: [...first.pages, ...late.pages],
  };
  for (let index = 0; index < count; index++) {
    const due = times(first.pages[0]!, index);
    const is = Math.min(...late.pages.map((words) => times(words, index)));
    if (!due) continue;
    outcome.expected++;
    if (is === 0) outcome.lost.push(index);
    else if (times(late.pages[0]!, index) > due) outcome.twice.push(index);
  }
  return outcome;
}

export function editOf(page: Page, seed: number, kind: string): Edit {
  const { below } = randomly(seed ^ 0x5bd1e995);
  const count = linesOf(write(page).getXmlFragment("default")).length;
  const line = below(count);
  const isMany = ["range", "blocks"].includes(KEYS[kind]?.at ?? "") || kind in PASTED;
  return { kind, line, past: isMany ? Math.min(count - 1 - line, below(3)) : 0, offset: below(7) };
}

export type Tally = {
  tried: number;
  bad: number;
  letters: number;
  lost: number;
  twice: number;
  first?: number;
};

export function tally(
  open: Open,
  rounds: number,
  seed: number,
  order: Order,
  kinds: readonly string[] = KINDS,
) {
  const found = new Map<string, Tally>();
  for (const kind of kinds) {
    const own: Tally = { tried: 0, bad: 0, letters: 0, lost: 0, twice: 0 };
    for (let round = 0; round < rounds; round++) {
      const at = seed + round * 7919;
      const page = pageOf(at);
      const outcome = tryEdit(open, page, editOf(page, at, kind), at, order);
      if (!outcome) continue;
      own.tried++;
      own.letters += outcome.expected;
      own.lost += outcome.lost.length;
      own.twice += outcome.twice.length;
      if (outcome.lost.length) {
        own.bad++;
        own.first ??= at;
      }
    }
    found.set(kind, own);
  }
  return found;
}

// Of the letters, how many may be lost where the change comes to the server first and it forgets lines at once: those
// in lines that had to be written again. Of few pages the share says little.
const LIMIT = 0.06;

export function keptTextSuite(open: Open, rounds: number) {
  const totals = (order: Order) => {
    const all = { lost: [] as string[], twice: [] as string[], letters: 0, gone: 0 };
    for (const [kind, { lost, twice, letters, first }] of tally(open, rounds, 1, order)) {
      all.letters += letters;
      all.gone += lost;
      if (lost) all.lost.push(`${kind}: ${lost} of ${letters}, first at ${first}`);
      if (twice) all.twice.push(`${kind}: ${twice} of ${letters}`);
    }
    return all;
  };
  test.each(["letters first", "change first, kept", "no server"] as const)(
    "a change of blocks loses nothing someone else types in another line (%s)",
    (order) => {
      const { lost, twice, letters } = totals(order);
      expect(letters).toBeGreaterThan(80 * rounds);
      expect({ lost, twice }).toEqual({ lost: [], twice: [] });
    },
    120_000,
  );
  test("no more is lost than has to be where the server forgets a line at once", () => {
    const { gone, twice, letters } = totals("change first");
    expect(twice).toEqual([]);
    expect(gone / letters).toBeLessThan(rounds < 60 ? 2 * LIMIT : LIMIT);
  }, 120_000);
}
