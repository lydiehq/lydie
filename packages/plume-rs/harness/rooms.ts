import type { Node } from "prosemirror-model";
import type * as Yjs from "yjs";

import { ReferenceView } from "../../plume/test/view";
// Two to four people on one page, each with an engine of their own: the web editor's real binding, the
// JavaScript engine and the native one. What they send comes late, twice and out of order, and when all
// of it has arrived everyone has the same page. That is asked of every room by itself, whatever the engines
// are: two that are wrong in the same way are no less wrong.
import { listening } from "./caught";
import { Content, documentOf, operation, scene, schemaOf } from "./generate-intents";
import { isError, isPlanted, Work } from "./intents";
import type { Failing, PlumeEngine, PlumeOp, PlumeReference } from "./intents";
import { decode, docOf, encode, WebEditor } from "./peer";
import type { PeerEdit } from "./peer";
import type { Plume } from "./plume";
import { mixSeed, Random } from "./random";
import type { Json } from "./runner";
import type { SharedModules } from "./shared-modules";

// "old web": an app from before the web kept what it cannot show.
export type Kind = "web" | "old web" | "plume" | "native";
type Turn =
  | { who: number; op: PlumeOp }
  | { who: number; edit: PeerEdit; seed: number }
  // What fails for them from then on.
  | { who: number; fails: Failing }
  // Another app with the page open leaves something in it that no editor here shows, or takes all of that away.
  | { who: number; stray: Stray; seed: number }
  // What `from` sent and `to` has not: some of it, by `seed`, or all.
  | { from: number; to: number; seed?: number };

export type Room = {
  definition: string;
  doc: Json;
  kinds: Kind[];
  turns: Turn[];
};

export type RoomEnd = {
  // Bytes: every encoded state is the same. Content: the states are, read into a new document. Read-only:
  // they are, and the page does not fit the definition. Threw: an engine refused something with an error
  // (`about`), or caught one of its own and said so, so there is no end to judge. Apart: what must not be, by the name in `about`.
  end: "bytes" | "content" | "read-only" | "threw" | "apart";
  about?: string;
  // Of what was thrown, and when: the index of the turn, none for one after the last, and the room's clock.
  stack?: string;
  at?: { turn: number | null; clock: number };
  reason?: string;
  sent: number;
  // How often blocks were selected while someone else's change came, and still were.
  watched?: number;
  documents: string[];
  // What a reader who comes now sees.
  page?: string;
};

type Selected = {
  lines: number;
  from: number;
  to: number;
  // Neither of the first three: text, a stretch of it or a caret.
  blocks: boolean;
  cells: boolean;
  object: boolean;
  range: boolean;
};
// `path`: the elements it is in.
type Line = { id: string; words: string; path: string[] };
// `own`: the lines in the selected blocks, none for text.
type Chosen = { own: Line[]; lines: Line[] };

type Replica = {
  sent: string[];
  // What each of the others still has to give it.
  waiting: string[][];
  // While they do something. The web editor only fails to read.
  fails?: Failing;
  hasFailed?: boolean;
  // Which of the lines the view shows are in the selected blocks, when blocks are selected; and whether that is
  // a stretch of text.
  selected?(): Selected | null;
  // What they had selected themselves, while an object stands in for it on a page without a line.
  chosen?: Chosen;
  apply(updates: string[]): void;
  act(turn: Turn): void;
  state(): string;
  doc(): Node;
  // Whether an update builds on one it never got, and what an app does then: asks the server for the rest.
  hasGap(): boolean;
  // The same for one that does not ask.
  isWaiting?(): boolean;
  fetch(from: (vector: string) => string): void;
  // Whether the page can only be read now, and why.
  locked(): boolean;
  reason(): string | null;
  close(): void;
};

class Threw extends Error {}

function webReplica(
  plume: Plume,
  room: Room,
  reference: PlumeReference,
  state: string,
  client: number,
  old: boolean,
): Replica {
  const { Y } = plume.shared!;
  const doc = new Y.Doc();
  doc.clientID = client;
  Y.applyUpdate(doc, decode(state));
  const sent: string[] = [];
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "room") sent.push(encode(update));
  });
  const editor = new WebEditor(plume, reference.schema(room.definition, false), doc, old);
  return {
    sent,
    waiting: [],
    apply: (updates) =>
      doc.transact(() => updates.forEach((update) => Y.applyUpdate(doc, decode(update))), "room"),
    act(turn) {
      if ("edit" in turn) editor.edit(turn.edit, new Random(turn.seed), true);
      if ("stray" in turn) doc.transact(() => strayEdit(doc, Y, turn.stray, new Random(turn.seed)));
    },
    state: () => encode(Y.encodeStateAsUpdate(doc)),
    doc: () => editor.state.doc,
    locked: () => editor.locked,
    reason: () => null,
    hasGap: () => false,
    isWaiting: () => doc.store.pendingStructs !== null || doc.store.pendingDs !== null,
    fetch() {},
    close() {
      editor.destroy();
      doc.destroy();
    },
  };
}

function hostReplica(
  engine: PlumeEngine,
  room: Room,
  reference: PlumeReference,
  state: string,
  client: number,
  tick: (ms: number) => void,
): Replica {
  const text = engine.open(room.definition, { mac: true, state, client }, { client });
  if (isError(text)) throw new Threw(`open: ${text}`);
  const { id, ...opened } = JSON.parse(text) as { id: number };
  const sent: string[] = [];
  let page: { editable: boolean; reason: string | null; gap?: boolean } = {
    editable: true,
    reason: null,
  };
  const call = (method: string, ...args: Json[]) => {
    const answer = engine.call(method, id, ...args);
    if (isError(answer)) throw new Threw(`${method}: ${answer}`);
    if (answer.startsWith("{")) {
      const made = JSON.parse(answer) as { yjs?: string[] } & Partial<typeof page>;
      sent.push(...(made.yjs ?? []));
      if (made.editable !== undefined) page = made as typeof page;
    }
    return answer;
  };
  const doc = () =>
    docOf(reference.plume, reference.schema(room.definition, true), call("document"));
  const update = (method: string, ...args: Json[]) => JSON.parse(call(method, ...args)) as never;
  const view = new ReferenceView(
    { dispatch: (intent: Json) => update("dispatch", intent), subscribe: () => () => {} } as never,
    opened as never,
  );
  const work = new Work(view, call, update, tick, { ...reference, doc }, id, undefined, true);
  sent.push(...(opened as { yjs: string[] }).yjs);
  page = opened as unknown as typeof page;
  return {
    sent,
    waiting: [],
    apply: (updates) => view.apply(update("applyUpdates", updates)),
    act(turn) {
      if ("op" in turn && page.editable) work.op(turn.op);
    },
    state: () => engine.call("state", id),
    doc,
    locked: () => !page.editable,
    hasGap: () => page.gap === true,
    fetch(from) {
      const vector = engine.call("stateVector", id);
      view.apply(update("applyUpdates", [from(vector)]));
    },
    reason: () => page.reason,
    selected() {
      const { blocks, selection, partial } = view;
      // A fold stands for lines that are not shown.
      if (partial || !selection || blocks.some(({ type }) => type === "fold")) return null;
      const { anchor, head } = selection;
      const at = [anchor, head].map((end) => blocks.findIndex(({ key }) => key === end.block));
      const [from, to] = [Math.min(...at), Math.max(...at)];
      const range = anchor.block !== head.block || anchor.offset !== head.offset;
      const kinds = { blocks: selection.blocks === true, cells: selection.cells === true };
      const object = from === to && range && blocks[from]?.kind === "atom" && !kinds.blocks;
      return { lines: blocks.length, from, to, ...kinds, object, range };
    },
    close: () => void engine.close(id),
  };
}

type Stray = "text" | "block" | "none";

// Text beside blocks or a block nobody knows, on the page or in what holds blocks.
function strayEdit(doc: Yjs.Doc, Y: SharedModules["Y"], stray: Stray, random: Random) {
  const page = doc.getXmlFragment("default");
  const elementsIn = (holder: Yjs.XmlFragment) =>
    (holder.toArray() as unknown[]).filter(
      (child): child is Yjs.XmlElement => child instanceof Y.XmlElement,
    );
  const holders: Yjs.XmlFragment[] = [page];
  for (const holder of holders)
    holders.push(...elementsIn(holder).filter((child) => elementsIn(child).length > 0));
  // A line may hold elements too: a break, a link to a page.
  const inline = /^(?:paragraph|heading|codeBlock)$/;
  const own = holders.filter(
    (each) => !(each instanceof Y.XmlElement && inline.test(each.nodeName)),
  );
  if (stray === "none") {
    for (const holder of own)
      for (let index = holder.length - 1; index >= 0; index--) {
        const child = holder.get(index);
        if (child instanceof Y.XmlText || (child as Yjs.XmlElement).nodeName === "kanban")
          holder.delete(index, 1);
      }
    return;
  }
  const holder = random.chance(0.4) ? page : random.pick(own);
  const made = stray === "text" ? new Y.XmlText("loose") : new Y.XmlElement("kanban");
  holder.insert(random.int(holder.length + 1), [made]);
}

// The lines of a page as the schema has them, each with the element it is in, by the page's own elements: what an
// engine makes of them is not asked. Null when what is shown is something else.
function linesOf(doc: Yjs.Doc, Y: SharedModules["Y"], shown: Node) {
  const lines: Line[] = [];
  const { nodes } = shown.type.schema;
  const visit = (holder: Yjs.XmlFragment, node: Node, path: string[]): boolean => {
    const children = (holder.toArray() as unknown[]).filter(
      (child): child is Yjs.XmlElement => child instanceof Y.XmlElement && !!nodes[child.nodeName],
    );
    const idOf = (element: Yjs.XmlFragment) => JSON.stringify(element._item?.id ?? null);
    // The line an empty container is shown with.
    if (!children.length && node.childCount === 1 && node.child(0).isTextblock) {
      lines.push({ id: idOf(holder), words: "", path });
      return true;
    }
    if (children.length !== node.childCount) return false;
    return children.every((element, index) => {
      const child = node.child(index);
      if (element.nodeName !== child.type.name) return false;
      if (!child.isTextblock && !child.isAtom)
        return visit(element, child, [...path, idOf(element)]);
      lines.push({ id: idOf(element), words: JSON.stringify(child.toJSON()), path });
      return true;
    });
  };
  return visit(doc.getXmlFragment("default"), shown, []) ? lines : null;
}

// Without a caret of its own, which could be in the middle of a character.
function placed(op: PlumeOp): PlumeOp {
  if (op.do !== "replace") return op;
  const { caret: _, extend: __, ...rest } = op;
  return rest;
}

export function roomOf(seed: number): Room {
  const random = new Random(seed);
  const definition = random.pick([
    "standard",
    "lydie",
    "hosted",
    "hosted commented",
    "hosted commented",
  ]);
  const content = new Content(random, schemaOf(definition));
  const doc = documentOf(content).toJSON() as Json;
  const count = 2 + random.int(3);
  const kinds = Array.from({ length: count }, () =>
    random.pick<Kind>(["web", "old web", "plume", "native", "native"]),
  );
  kinds[0] = "native";
  if (random.chance(0.6)) kinds[1] = random.chance(0.8) ? "web" : "old web";
  const seeded = () => random.int(2 ** 31);
  // An undo can put text back where two replicas order it differently, in Yjs as it is.
  const undoes = random.chance(0.4);
  const allowed = (op: PlumeOp) =>
    op.do !== "respond" &&
    !(op.do === "intent" && op.stale) &&
    (undoes || !/z"|"undo"|"redo"/i.test(JSON.stringify(op)));
  const turns: Turn[] = [];
  const act = (who: number) => {
    if (kinds[who]!.endsWith("web")) {
      const edit = random.weighted<PeerEdit>([
        [8, "type"],
        [8, "steps"],
        [undoes ? 3 : 0, "undo"],
        [undoes ? 1 : 0, "redo"],
      ]);
      turns.push({ who, edit, seed: seeded() });
      return;
    }
    const made: PlumeOp[] = random.chance(0.06)
      ? scene(random, content)
      : random.chance(0.12)
        ? [{ do: random.pick(["comment", "prepend"] as const), seed: seeded() }]
        : [operation(random, definition, content)];
    turns.push(...made.filter(allowed).map((op) => ({ who, op: placed(op) })));
  };
  for (let left = 4 + random.int(random.pick([20, 60, 120])); left > 0; left--) {
    if (random.chance(0.6)) act(random.int(count));
    else {
      const from = random.int(count);
      const to = (from + 1 + random.int(count - 1)) % count;
      turns.push({ from, to, ...(random.chance(0.4) ? { seed: seeded() } : {}) });
    }
  }
  // Half a character is only to come from an engine: none is given, nor what HTML's rules make U+FFFD of.
  const half = /&#(?:xD83D|1114112|0);|\\ud[89a-f][\da-f]{2}/g;
  return JSON.parse(JSON.stringify({ definition, doc, kinds, turns }).replace(half, "x")) as Room;
}

function hand(replica: Replica, from: number, seed?: number) {
  const waiting = replica.waiting[from]!;
  let now = waiting.splice(0);
  if (seed !== undefined) {
    const random = new Random(seed);
    now = now.filter((update) => random.chance(0.7) || !waiting.push(update));
    if (now.length && random.chance(0.4)) now.push(random.pick(now));
    for (let i = now.length - 1; i > 0; i--) {
      const j = random.int(i + 1);
      [now[i], now[j]] = [now[j]!, now[i]!];
    }
  }
  if (now.length) replica.apply(now);
}

type Engines = { plume: PlumeReference; native: PlumeEngine };

const HALF = "\ufffd";
export const BEHIND = "it can be written on, and is behind the page";
export const OTHERS = "others' blocks are selected than were";
export const CUT = "a character is cut in two";
export const LOCKED = "read-only, and the page fits";
export const DISAGREE = "with the JavaScript engine it ends otherwise";

type Shown = { type?: string; text?: string; marks?: { type: string }[]; content?: Shown[] };

// The page is the same page
// - whatever the order of a text's marks: Yjs keeps a text's formats as a set, and where comments overlap
//   each reader puts them in the order they came to it. What is marked with what is the page;
// - without the marks on what is not text, which y-prosemirror does not keep;
// - with U+FFFD for half a character, which is what an update makes of it.
function kept(doc: Node): string {
  const clean = ({ marks, content, ...own }: Shown): Shown => {
    if (own.type === "text") {
      const sorted = marks?.map((mark) => JSON.stringify(mark)).sort();
      return sorted ? { ...own, marks: sorted.map((mark) => JSON.parse(mark) as never) } : own;
    }
    if (!content) return own;
    const made: Shown[] = [];
    for (const child of content.map(clean)) {
      const last = made.at(-1);
      const joins = last?.type === "text" && child.type === "text";
      if (joins && JSON.stringify(last.marks) === JSON.stringify(child.marks))
        last.text = `${last.text}${child.text}`;
      else made.push(child);
    }
    return { ...own, content: made };
  };
  const text = JSON.stringify(clean(doc.toJSON() as Shown));
  return text.replace(/\\ud[89a-f][\da-f]{2}/g, HALF);
}

export function runRoom(engines: Engines, room: Room): RoomEnd {
  const { plume: reference } = engines;
  const { plume } = reference;
  const { Y, web } = plume.shared!;
  let now = 1_000_000;
  const tick = (ms: number) => {
    now += ms;
    reference.clock(now);
    engines.native.clock(now);
    (globalThis as { plumeNow?: () => number }).plumeNow = () => now;
  };
  tick(0);
  const first = new Y.Doc();
  first.clientID = 900;
  const node = plume.model.Node.fromJSON(
    reference.schema(room.definition, true) as never,
    room.doc,
  );
  first.transact(() =>
    web.prosemirrorToYXmlFragment(node as never, first.getXmlFragment("default")),
  );
  const state = encode(Y.encodeStateAsUpdate(first));
  const replicas: Replica[] = [];
  const isFailing = room.turns.some((turn) => "fails" in turn);
  let sent = 0;
  let watched = 0;
  let turnNow: number | null = null;
  let caught: Pick<RoomEnd, "about" | "stack" | "at"> | undefined;
  const stop = listening(({ line, cause }) => {
    if (isFailing && isPlanted(cause)) return;
    const at = { turn: turnNow, clock: now };
    caught ??= { about: `caught: ${line}: ${String(cause)}`, stack: cause?.stack, at };
  });
  const all: string[] = [state];
  const readingOf = (state: string) => {
    const opened = reference.open(
      room.definition,
      { mac: true, state, client: 77 },
      { client: 77 },
    );
    if (isError(opened)) throw new Threw(`open: ${opened}`);
    const { id } = JSON.parse(opened) as { id: number };
    const page = kept(reference.doc(id));
    reference.close(id);
    return page;
  };
  const failing = (what: Failing) => {
    reference.fails(what);
    engines.native.fails(what);
    (globalThis as { plumeWebFails?: Failing }).plumeWebFails = what;
  };
  let isBehind = false;
  let isOther = false;
  const pageOf = (replica: Replica): Line[] | null => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, decode(replica.state()));
    return linesOf(doc, Y, replica.doc());
  };
  const hasLine = (replica: Replica) => {
    let has = false;
    replica.doc().descendants((node) => void (has ||= node.isTextblock));
    return has;
  };
  // What someone has selected before a change of another's; null where the view does not tell.
  const chosenIn = (replica: Replica): Chosen | null => {
    const now = replica.selected?.();
    if (!now || now.cells) return null;
    if (!now.blocks && !now.object) return { own: [], lines: [] };
    const lines = pageOf(replica);
    // With folds the view has fewer lines than the page, and with one object there all is selected as it is.
    if (lines?.length !== now.lines || (now.object && lines.length === 1)) return null;
    return { own: lines.slice(now.from, now.to + 1), lines };
  };
  // After it the same blocks are selected, fewer, or a caret, and never another block. On a page without a line
  // there is no place for a caret and an object stands in: then it is asked again after the next change.
  const keeping = (replica: Replica, run: () => void) => {
    const chosen = replica.chosen ?? chosenIn(replica);
    run();
    replica.chosen = undefined;
    const after = replica.selected?.();
    if (!chosen || !after) return;
    if (!hasLine(replica)) {
      replica.chosen = chosen;
      return;
    }
    const { own, lines } = chosen;
    if (!after.blocks && !after.object) {
      // Someone who has a whole callout selected has it still, though the view shows a stretch of what is in it.
      const isIn = ({ path }: Line) => path.some((id) => own[0]!.path.includes(id));
      const isInside = () =>
        pageOf(replica)
          ?.slice(after.from, after.to + 1)
          .every(isIn) ?? true;
      if (after.cells || (own.length && after.range && !isInside())) isOther = true;
      return;
    }
    const now = pageOf(replica);
    if (now?.length !== after.lines) return;
    watched++;
    // Where some of the blocks of one parent were selected, one that has come since is told from what came in them.
    const paths = own.map(({ path, id }) => [...path, id]);
    let depth = 0;
    while (paths.every((path) => path.length > depth + 1 && path[depth] === paths[0]?.[depth]))
      depth++;
    const blocks = new Set(paths.map((path) => path[depth]));
    const parent = paths[0]?.[depth - 1];
    const all = parent ? lines.filter(({ path }) => path.includes(parent)) : lines;
    const isSome = blocks.size > 1 && all.length > own.length;
    const isOwn = ({ id, words, path }: Line) =>
      own.some((line) => line.id === id || line.words === words) ||
      (!lines.some((line) => line.id === id) && (!isSome || blocks.has([...path, id][depth])));
    if (!own.length || !now.slice(after.from, after.to + 1).every(isOwn)) isOther = true;
  };
  // What they do themselves is their own choice.
  const choosing = (replica: Replica, turn: Turn) => {
    const selected = () => JSON.stringify(replica.selected?.());
    const [before, sent] = [selected(), replica.sent.length];
    replica.act(turn);
    const isSelect = "op" in turn && JSON.stringify(turn.op).includes('"select');
    if (isSelect || before !== selected() || replica.sent.length !== sent)
      replica.chosen = undefined;
  };
  // What they do, with what is to fail for them; one who can write on the page then has all of it before them.
  const during = (replica: Replica, run: () => void) => {
    if (!replica.hasFailed) return run();
    failing(replica.fails ?? "");
    try {
      run();
    } finally {
      failing("");
    }
    if (replica.locked() || replica.hasGap() || replica.isWaiting?.()) return;
    if (kept(replica.doc()) !== readingOf(replica.state())) isBehind = true;
  };
  const spread = () => {
    let any = false;
    for (const [from, replica] of replicas.entries())
      for (const update of replica.sent.splice(0)) {
        any = true;
        sent++;
        all.push(update);
        for (const [to, other] of replicas.entries())
          if (to !== from) other.waiting[from]!.push(update);
      }
    return any;
  };
  const ended = (end: RoomEnd["end"], about?: string): RoomEnd => ({
    end: caught ? "threw" : end,
    ...(about ? { about } : {}),
    ...caught,
    sent,
    watched,
    documents: end === "threw" ? [] : replicas.map((own) => kept(own.doc())),
  });
  try {
    for (const [index, kind] of room.kinds.entries()) {
      // Neither the order they came in nor that of the one before.
      const client = [50, 7, 3_000_000_000, 1200, 640][index]!;
      const made =
        kind === "web" || kind === "old web"
          ? webReplica(plume, room, reference, state, client, kind === "old web")
          : hostReplica(engines[kind], room, reference, state, client, tick);
      made.waiting = room.kinds.map(() => []);
      replicas.push(made);
    }
    spread();
    for (const [index, turn] of room.turns.entries()) {
      turnNow = index;
      if ("fails" in turn) {
        const replica = replicas[turn.who]!;
        replica.fails = turn.fails;
        replica.hasFailed = true;
      } else if ("who" in turn)
        during(replicas[turn.who]!, () => choosing(replicas[turn.who]!, turn));
      else
        during(replicas[turn.to]!, () =>
          keeping(replicas[turn.to]!, () => hand(replicas[turn.to]!, turn.from, turn.seed)),
        );
      spread();
    }
    turnNow = null;
    if (isFailing) {
      // Nothing fails any more, and someone writes: only a change has a locked page shown.
      for (const replica of replicas) replica.fails = "";
      const other = new Y.Doc();
      other.clientID = 901;
      Y.applyUpdate(other, decode(state));
      const line = new Y.XmlElement("paragraph");
      line.insert(0, [new Y.XmlText("mended")]);
      const page = other.getXmlFragment("default");
      other.on("update", (update: Uint8Array) => {
        all.push(encode(update));
        for (const replica of replicas) replica.waiting[0]!.push(encode(update));
      });
      page.insert(page.length, [line]);
    }
    // Everything that is under way, and what is written on seeing it.
    for (
      let round = 0;
      replicas.some(({ waiting }) => waiting.some((own) => own.length));
      round++
    ) {
      if (round > 30) return ended("apart", "they never stop writing");
      for (const replica of replicas)
        for (const from of replica.waiting.keys()) {
          during(replica, () => hand(replica, from));
          spread();
        }
    }
    // An app with a gap asks the server, which has all that was sent.
    for (let round = 0; round < 5 && replicas.some((own) => own.hasGap()); round++) {
      const server = new Y.Doc();
      for (const update of all) Y.applyUpdate(server, decode(update));
      const from = (vector: string) => encode(Y.encodeStateAsUpdate(server, decode(vector)));
      for (const replica of replicas) if (replica.hasGap()) replica.fetch(from);
      while (spread())
        for (const replica of replicas)
          for (const other of replica.waiting.keys()) hand(replica, other);
    }
    const { documents } = ended("bytes");
    // What a locked copy changed is not sent before the page fits, so it is asked of the others.
    const open = replicas.filter((own) => !own.locked());
    const states = (open.length ? open : replicas).map((own) => own.state());
    const reader = new Y.Doc();
    Y.applyUpdate(reader, decode(states[0]!));
    const read = web.yXmlFragmentToProseMirrorRootNode(
      reader.getXmlFragment("default"),
      reference.schema(room.definition, true) as never,
    ) as never as Node;
    let page = kept(read);
    // An engine shows a line where the page has none, so it is asked where that reading is not enough.
    if (documents.some((text) => text !== page)) page = readingOf(states[0]!);
    const canonical = (text: string) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, decode(text));
      return encode(Y.encodeStateAsUpdate(doc));
    };
    if ([page, ...documents].some((text) => text.includes(HALF))) return ended("apart", CUT);
    const same = new Set(states).size === 1;
    if (open.length && !same && new Set(states.map(canonical)).size > 1)
      return ended("apart", "the pages differ");
    const reason = replicas.map((own) => own.reason()).find(Boolean);
    if (replicas.some((own) => own.locked())) {
      const fits = reference.check(room.definition, { state: states[0]!, client: 77 });
      const end = fits === '{"ok":true}' ? ended("apart", LOCKED) : ended("read-only");
      return { ...end, ...(reason ? { reason } : {}) };
    }
    if (documents.some((text) => text !== page)) {
      const hosts = documents.filter((_, i) => !room.kinds[i]!.endsWith("web"));
      const isWeb = hosts.every((text) => text === page);
      const about = isWeb ? "a web editor shows what the page has not" : "the documents differ";
      return { ...ended("apart", about), page };
    }
    if (isBehind) return ended("apart", BEHIND);
    if (isOther) return ended("apart", OTHERS);
    return ended(same ? "bytes" : "content");
  } catch (error) {
    const stack = error instanceof Error ? error.stack : undefined;
    const at = { turn: turnNow, clock: now };
    return { end: "threw", about: String(error), stack, at, sent, documents: [] };
  } finally {
    stop();
    for (const replica of replicas) replica.close();
  }
}

// The generator has the app ask for two things no page can hold, and an engine has to refuse them: a second line
// in a table cell of a folder's page, which holds one, and a node of no known type for an answer. Told by the turn
// that asked, not by the words alone.
export function isRefusal({ definition, turns }: Room, { end, at, about = "" }: RoomEnd): boolean {
  const turn = end === "threw" ? turns[at?.turn ?? -1] : undefined;
  if (!turn || !("op" in turn)) return false;
  const { op } = turn;
  if (op.do === "prepend")
    return (
      definition === "lydie" &&
      /^Error: transact: .*Invalid content for node table(?:Cell|Header)/.test(about)
    );
  const asked = JSON.stringify(op);
  return (
    asked.includes('"respond"') &&
    asked.includes('"value":{"type":"nothing"') &&
    about.includes("Unknown node type: nothing")
  );
}

export type Verdict = { own: RoomEnd; theirs?: RoomEnd; fault: string | null };

// The room's own end, and for one that does not end with one page also whether the JavaScript engine in the
// native one's place ends it so too.
export function judgeRoom(engines: Engines, room: Room): Verdict {
  const own = runRoom(engines, room);
  if (own.end === "bytes" || own.end === "content") return { own, fault: null };
  const theirs = runRoom({ ...engines, native: engines.plume }, room);
  const same =
    own.end === theirs.end && JSON.stringify(own.documents) === JSON.stringify(theirs.documents);
  if (!same) return { own, theirs, fault: DISAGREE };
  return { own, theirs, fault: own.end === "apart" ? own.about! : null };
}

// What people and their editors do, without steps nobody makes and content nobody has.
export function realRoom(room: Room): Room {
  const isReal = (turn: Turn) => {
    if (!("who" in turn)) return true;
    if ("edit" in turn) return turn.edit !== "steps";
    if ("fails" in turn || "stray" in turn) return true;
    if (turn.op.do === "intent") return !("fragment" in turn.op.intent);
    // Made up, it may begin in the middle of a character, where a menu's own never does.
    if (turn.op.do === "command") return !JSON.stringify(turn.op).includes('"range"');
    return !["remote", "remoteText", "comment", "prepend"].includes(turn.op.do);
  };
  return { ...room, turns: room.turns.filter(isReal) };
}

// For one or two of them reading the page or showing it fails for a while.
export function failingRoom(room: Room, seed: number): Room {
  const random = new Random(mixSeed(seed, 3));
  const turns = [...room.turns];
  // An app from before kept nothing it could not show.
  const kinds = room.kinds.map((kind) => (kind === "old web" ? "web" : kind));
  for (let left = 1 + random.int(2); left > 0; left--) {
    const who = random.int(kinds.length);
    const isWeb = kinds[who] === "web";
    const from = random.int(turns.length + 1);
    const to = from + 1 + random.int(turns.length - from + 1);
    turns.splice(from, 0, { who, fails: isWeb ? "reads" : random.pick(["reads", "shows"]) });
    if (to <= turns.length) turns.splice(to, 0, { who, fails: "" });
  }
  return { ...room, kinds, turns };
}

// Someone has blocks selected while the page holds what does not fit, and goes on once that is gone.
export function strayRoom(room: Room, seed: number): Room {
  const random = new Random(mixSeed(seed, 5));
  const seeded = () => random.int(2 ** 31);
  // An app from before deletes what it cannot show.
  const kinds = room.kinds.map((kind) => (kind === "old web" ? "web" : kind));
  let app = kinds.indexOf("web");
  if (app < 0) app = kinds.push("web") - 1;
  const others = [...kinds.keys()].filter((who) => who !== app && kinds[who] !== "web");
  const who = random.pick(others);
  const turns = [...room.turns];
  const leave = (stray: Stray): Turn[] => [
    { who: app, stray, seed: seeded() },
    { from: app, to: who },
  ];
  const press = (key: string): Turn => ({
    who,
    op: { do: "intent", intent: { type: "key", key } },
  });
  const first = random.int(12);
  for (let left = 1 + random.int(2); left > 0; left--)
    turns.splice(
      random.int(turns.length + 1),
      0,
      {
        who,
        op: { do: "select", anchor: [first, 0], head: [first + random.int(3), 0], blocks: true },
      },
      ...Array.from({ length: 1 + random.int(3) }, () =>
        leave(random.pick<Stray>(["text", "text", "block"])),
      ).flat(),
      ...leave("none"),
      ...(random.chance(0.5) ? [press("Backspace")] : []),
    );
  turns.push({ who: app, stray: "none", seed: 0 });
  return { ...room, kinds, turns };
}

export const orderedRoom = (room: Room): Room => ({
  ...room,
  turns: room.turns.map((turn) => ("from" in turn ? { from: turn.from, to: turn.to } : turn)),
});

type Tree = { type: string; content?: Tree[]; text?: string; marks?: Json; attrs?: Json };

function* lessText(text: string): Generator<string> {
  const chars = [...text];
  if (chars.length < 2) return;
  for (const part of [chars.slice(0, 1), chars.slice(-1), chars.slice(1), chars.slice(0, -1)])
    yield part.join("");
}

// The documents that have one thing less.
function* lessOf(node: Tree): Generator<Tree> {
  const { content, text, marks, attrs } = node;
  if (marks) yield { ...node, marks: undefined };
  if (attrs) yield { ...node, attrs: undefined };
  if (text) for (const less of lessText(text)) yield { ...node, text: less };
  if (!content) return;
  yield { ...node, content: undefined };
  for (const [i, child] of content.entries()) {
    const instead = (...own: Tree[]) => ({
      ...node,
      content: [...content.slice(0, i), ...own, ...content.slice(i + 1)],
    });
    yield instead();
    if (child.content) yield instead(...child.content);
    for (const less of lessOf(child)) yield instead(less);
  }
}

function* lessRoom(room: Room, valid: (doc: Json) => boolean): Generator<Room> {
  const { turns, kinds } = room;
  for (let size = Math.max(1, turns.length >> 1); size >= 1; size >>= 1)
    for (let i = 0; i + size <= turns.length; i += size)
      yield { ...room, turns: [...turns.slice(0, i), ...turns.slice(i + size)] };
  if (kinds.length > 2)
    for (const gone of kinds.keys()) {
      const now = (who: number) => (who > gone ? who - 1 : who);
      const left = turns.flatMap((turn): Turn[] => {
        if ("who" in turn) return turn.who === gone ? [] : [{ ...turn, who: now(turn.who) }];
        if (turn.from === gone || turn.to === gone) return [];
        return [{ ...turn, from: now(turn.from), to: now(turn.to) }];
      });
      yield { ...room, kinds: kinds.filter((_, i) => i !== gone), turns: left };
    }
  for (const doc of lessOf(room.doc as Tree)) {
    const own = JSON.parse(JSON.stringify(doc)) as Json;
    if (valid(own)) yield { ...room, doc: own };
  }
  for (const [i, turn] of turns.entries()) {
    const instead = (own: Turn) => ({ ...room, turns: turns.map((t, j) => (j === i ? own : t)) });
    if ("from" in turn && turn.seed !== undefined) yield instead({ from: turn.from, to: turn.to });
    if ("op" in turn && turn.op.do === "type")
      for (const text of lessText(turn.op.text))
        yield instead({ ...turn, op: { do: "type", text } });
  }
}

// The smallest room found that ends with the same fault.
export function shrinkRoom(
  engines: Engines,
  room: Room,
  isSame: (verdict: Verdict) => boolean,
  ms = 12_000,
): Room {
  const { model } = engines.plume.plume;
  const end = performance.now() + ms;
  const schema = engines.plume.schema(room.definition, true);
  const valid = (doc: Json) => {
    try {
      model.Node.fromJSON(schema as never, doc).check();
      return true;
    } catch {
      return false;
    }
  };
  let best = room;
  for (let found = true; found;) {
    found = false;
    for (const next of lessRoom(best, valid)) {
      if (performance.now() > end) return best;
      if (!isSame(judgeRoom(engines, next))) continue;
      best = next;
      found = true;
      break;
    }
  }
  return best;
}
