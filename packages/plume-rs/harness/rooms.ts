// Two to four people on one page, each with an engine of their own: the web editor's real binding, the
// JavaScript engine and the native one. What they send comes late, twice and out of order, and when all
// of it has arrived everyone has the same page. That is asked of every room by itself, whatever the engines
// are: two that are wrong in the same way are no less wrong.
import type { Node } from "prosemirror-model";

import { ReferenceView } from "../../plume/test/view";
import { Content, documentOf, operation, scene, schemaOf } from "./generate-intents";
import { isError, Work } from "./intents";
import type { PlumeEngine, PlumeOp, PlumeReference } from "./intents";
import { decode, docOf, encode, WebEditor } from "./peer";
import type { PeerEdit } from "./peer";
import type { Plume } from "./plume";
import { Random } from "./random";
import type { Json } from "./runner";

export type Kind = "web" | "plume" | "native";
type Turn =
  | { who: number; op: PlumeOp }
  | { who: number; edit: PeerEdit; seed: number }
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
  // (`about`), so there is no end to judge. Apart: what must not be, by the name in `about`.
  end: "bytes" | "content" | "read-only" | "threw" | "apart";
  about?: string;
  reason?: string;
  sent: number;
  documents: string[];
  // What a reader who comes now sees.
  page?: string;
};

type Replica = {
  sent: string[];
  // What each of the others still has to give it.
  waiting: string[][];
  apply(updates: string[]): void;
  act(turn: Turn): void;
  state(): string;
  doc(): Node;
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
): Replica {
  const { Y } = plume.shared!;
  const doc = new Y.Doc();
  doc.clientID = client;
  Y.applyUpdate(doc, decode(state));
  const sent: string[] = [];
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "room") sent.push(encode(update));
  });
  const editor = new WebEditor(plume, reference.schema(room.definition, false), doc);
  return {
    sent,
    waiting: [],
    apply: (updates) =>
      doc.transact(() => updates.forEach((update) => Y.applyUpdate(doc, decode(update))), "room"),
    act(turn) {
      if ("edit" in turn) editor.edit(turn.edit, new Random(turn.seed), true);
    },
    state: () => encode(Y.encodeStateAsUpdate(doc)),
    doc: () => editor.state.doc,
    locked: () => false,
    reason: () => null,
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
  let page: { editable: boolean; reason: string | null } = { editable: true, reason: null };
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
    reason: () => page.reason,
    close: () => void engine.close(id),
  };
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
    random.pick<Kind>(["web", "plume", "native", "native"]),
  );
  kinds[0] = "native";
  if (random.chance(0.6)) kinds[1] = "web";
  const seeded = () => random.int(2 ** 31);
  // An undo can put text back where two replicas order it differently, in Yjs as it is.
  const undoes = random.chance(0.4);
  const allowed = (op: PlumeOp) =>
    op.do !== "respond" &&
    !(op.do === "intent" && op.stale) &&
    (undoes || !/z"|"undo"|"redo"/i.test(JSON.stringify(op)));
  const turns: Turn[] = [];
  const act = (who: number) => {
    if (kinds[who] === "web") {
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
    turns.push(...made.filter(allowed).map((op) => ({ who, op })));
  };
  for (let left = 4 + random.int(random.pick([20, 60, 120])); left > 0; left--) {
    if (random.chance(0.6)) act(random.int(count));
    else {
      const from = random.int(count);
      const to = (from + 1 + random.int(count - 1)) % count;
      turns.push({ from, to, ...(random.chance(0.4) ? { seed: seeded() } : {}) });
    }
  }
  // What HTML's rules make U+FFFD of looks like half a character afterwards.
  const text = JSON.stringify(turns).replace(/&#(?:xD83D|1114112|0);/g, "");
  return { definition, doc, kinds, turns: JSON.parse(text) as Turn[] };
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
export const CUT = "a character is cut in two";
export const LOCKED = "read-only, and the page fits";
export const DISAGREE = "with the JavaScript engine it ends otherwise";

// A document as far as Yjs can keep it: a mark is only on text there. Half a character is U+FFFD, which
// is what an update makes of it.
function kept(doc: Node): string {
  const text = JSON.stringify(doc.toJSON(), (_key, value: { type?: string; marks?: unknown }) => {
    if (!value?.marks || value.type === "text") return value;
    const { marks: _, ...rest } = value;
    return rest;
  });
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
  let sent = 0;
  const spread = () => {
    let any = false;
    for (const [from, replica] of replicas.entries())
      for (const update of replica.sent.splice(0)) {
        any = true;
        sent++;
        for (const [to, other] of replicas.entries())
          if (to !== from) other.waiting[from]!.push(update);
      }
    return any;
  };
  const ended = (end: RoomEnd["end"], about?: string): RoomEnd => ({
    end,
    ...(about ? { about } : {}),
    sent,
    documents: end === "threw" ? [] : replicas.map((own) => kept(own.doc())),
  });
  try {
    for (const [index, kind] of room.kinds.entries()) {
      // Neither the order they came in nor that of the one before.
      const client = [50, 7, 3_000_000_000, 1200][index]!;
      const made =
        kind === "web"
          ? webReplica(plume, room, reference, state, client)
          : hostReplica(engines[kind], room, reference, state, client, tick);
      made.waiting = room.kinds.map(() => []);
      replicas.push(made);
    }
    spread();
    for (const turn of room.turns) {
      if ("who" in turn) replicas[turn.who]!.act(turn);
      else hand(replicas[turn.to]!, turn.from, turn.seed);
      spread();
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
          hand(replica, from);
          spread();
        }
    }
    const { documents } = ended("bytes");
    const states = replicas.map((own) => own.state());
    const reader = new Y.Doc();
    Y.applyUpdate(reader, decode(states[0]!));
    const read = web.yXmlFragmentToProseMirrorRootNode(
      reader.getXmlFragment("default"),
      reference.schema(room.definition, true) as never,
    ) as never as Node;
    // An empty page has its empty line, as every editor shows it.
    const page = kept(read.childCount ? read : (read.type.createAndFill() ?? read));
    const canonical = (text: string) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, decode(text));
      return encode(Y.encodeStateAsUpdate(doc));
    };
    if ([page, ...documents].some((text) => text.includes(HALF))) return ended("apart", CUT);
    const same = new Set(states).size === 1;
    if (!same && new Set(states.map(canonical)).size > 1) return ended("apart", "the pages differ");
    const reason = replicas.map((own) => own.reason()).find(Boolean);
    if (replicas.some((own) => own.locked())) {
      const fits = reference.check(room.definition, { state: states[0]!, client: 77 });
      const end = fits === '{"ok":true}' ? ended("apart", LOCKED) : ended("read-only");
      return { ...end, ...(reason ? { reason } : {}) };
    }
    if (documents.some((text) => text !== page)) {
      const hosts = documents.filter((_, i) => room.kinds[i] !== "web");
      const isWeb = hosts.every((text) => text === page);
      const about = isWeb ? "a web editor shows what the page has not" : "the documents differ";
      return { ...ended("apart", about), page };
    }
    return ended(same ? "bytes" : "content");
  } catch (error) {
    return { end: "threw", about: String(error), sent, documents: [] };
  } finally {
    for (const replica of replicas) replica.close();
  }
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
    if (turn.op.do === "intent") return !("fragment" in turn.op.intent);
    return !["remote", "remoteText", "comment", "prepend"].includes(turn.op.do);
  };
  const turns = room.turns.filter(isReal).map((turn): Turn => {
    if (!("op" in turn) || turn.op.do !== "replace") return turn;
    const { caret: _, extend: __, ...op } = turn.op;
    return { ...turn, op };
  });
  return { ...room, turns };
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
export function shrinkRoom(engines: Engines, room: Room, fault: string, ms = 12_000): Room {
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
      if (judgeRoom(engines, next).fault !== fault) continue;
      best = next;
      found = true;
      break;
    }
  }
  return best;
}
