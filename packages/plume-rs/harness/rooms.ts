// Two to four people on one page, each with an engine of their own: the web editor's real binding, the
// JavaScript engine and the native one. What they send comes late, twice and out of order, and when all
// of it has arrived everyone has the same page.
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

export type Room = { definition: string; doc: Json; kinds: Kind[]; turns: Turn[] };

export type RoomEnd = {
  // Bytes: every encoded state is the same. Content: the states are, read into a new document.
  end: "bytes" | "content" | "threw" | "apart";
  about?: string;
  sent: number;
  documents: string[];
};

type Replica = {
  sent: string[];
  // What each of the others still has to give it.
  waiting: string[][];
  apply(updates: string[]): void;
  act(turn: Turn): void;
  state(): string;
  doc(): Node;
  reason(): string | null;
  close(): void;
};

class Threw extends Error {}

function webReplica(
  plume: Plume,
  definition: string,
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
  const editor = new WebEditor(plume, reference.schema(definition, false), doc);
  return {
    sent,
    waiting: [],
    apply: (updates) =>
      doc.transact(() => updates.forEach((update) => Y.applyUpdate(doc, decode(update))), "room"),
    act(turn) {
      if ("edit" in turn) editor.edit(turn.edit, new Random(turn.seed));
    },
    state: () => encode(Y.encodeStateAsUpdate(doc)),
    doc: () => editor.state.doc,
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
  let reason: string | null = null;
  const call = (method: string, ...args: Json[]) => {
    const answer = engine.call(method, id, ...args);
    if (isError(answer)) throw new Threw(`${method}: ${answer}`);
    if (answer.startsWith("{")) {
      const made = JSON.parse(answer) as { yjs?: string[]; reason?: string | null };
      sent.push(...(made.yjs ?? []));
      reason ??= made.reason ?? null;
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
  const work = new Work(view, call, update, tick, { ...reference, doc }, id);
  sent.push(...(opened as { yjs: string[] }).yjs);
  ({ reason } = opened as unknown as { reason: string | null });
  return {
    sent,
    waiting: [],
    apply: (updates) => view.apply(update("applyUpdates", updates)),
    act(turn) {
      if ("op" in turn && !reason) work.op(turn.op);
    },
    state: () => engine.call("state", id),
    doc,
    reason: () => reason,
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
    // A match past the end of a page that others made shorter is an error, in both engines.
    op.do !== "find" &&
    !(op.do === "intent" && op.stale) &&
    (undoes || !/z"|"undo"|"redo"/i.test(JSON.stringify(op)));
  // The first change that leaves a page as an empty one is not written, by either engine.
  const turns: Turn[] = kinds.flatMap((kind, who) =>
    kind === "web" ? [] : [{ who, op: { do: "type", text: "x" } }],
  );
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
  return { definition, doc, kinds, turns };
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

// A document as far as Yjs can keep it: a mark is only on text there, and half a character does not
// survive an update.
function kept(doc: Node): string {
  const text = JSON.stringify(doc.toJSON(), (_key, value: { type?: string; marks?: unknown }) => {
    if (!value?.marks || value.type === "text") return value;
    const { marks: _, ...rest } = value;
    return rest;
  });
  return text.replace(/\\ud[89a-f][\da-f]{2}/g, "\ufffd");
}

export function runRoom(
  engines: { plume: PlumeReference; native: PlumeEngine },
  room: Room,
): RoomEnd {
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
          ? webReplica(plume, room.definition, reference, state, client)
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
    const reason = replicas.map((own) => own.reason()).find(Boolean);
    if (reason) return ended("apart", `read-only: ${reason}`);
    const { documents } = ended("bytes");
    const states = replicas.map((own) => own.state());
    // What a reader who comes now sees.
    const read = () => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, decode(states[0]!));
      const schema = reference.schema(room.definition, true);
      return kept(
        web.yXmlFragmentToProseMirrorRootNode(
          doc.getXmlFragment("default"),
          schema as never,
        ) as never,
      );
    };
    const canonical = (text: string) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, decode(text));
      return encode(Y.encodeStateAsUpdate(doc));
    };
    const same = new Set(states).size === 1;
    const cut = documents.some((text) => text.includes("\ufffd"));
    if (!same && new Set(states.map(canonical)).size > 1)
      return ended("apart", cut ? "a character cut in two" : "the pages differ");
    if (!documents.every((text) => text === documents[0]))
      return ended(
        "apart",
        cut
          ? "a character cut in two"
          : documents.every((text, i) => text === read() || room.kinds[i] === "web")
            ? "a web editor shows what the page has not"
            : "the documents differ",
      );
    return ended(same ? "bytes" : "content");
  } catch (error) {
    return { end: "threw", about: String(error), sent, documents: [] };
  } finally {
    for (const replica of replicas) replica.close();
  }
}

// How a room with the native engine ends beside the same room with the JavaScript one in its place.
export function compareRoom(engines: { plume: PlumeReference; native: PlumeEngine }, room: Room) {
  const own = runRoom(engines, room);
  if (own.end === "bytes" || own.end === "content") return { own, fault: null };
  const theirs = runRoom({ ...engines, native: engines.plume }, room);
  const same =
    own.end === theirs.end && JSON.stringify(own.documents) === JSON.stringify(theirs.documents);
  return { own, fault: same ? null : { own, theirs } };
}

export function shrinkRoom(
  engines: Parameters<typeof runRoom>[0],
  room: Room,
  budget = 1500,
): Room {
  let best = room;
  for (let improved = true; improved && budget > 0;) {
    improved = false;
    search: for (let size = best.turns.length >> 1; size >= 1; size >>= 1)
      for (let i = 0; i + size <= best.turns.length; i += size) {
        if (budget-- <= 0) break search;
        const next = { ...best, turns: [...best.turns.slice(0, i), ...best.turns.slice(i + size)] };
        if (!compareRoom(engines, next).fault) continue;
        best = next;
        improved = true;
        break search;
      }
  }
  return best;
}
