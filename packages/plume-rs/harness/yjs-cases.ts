// Made-up sessions of several Yjs replicas that edit and send each other updates late, twice and out of
// order, and what each engine makes of them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as encoding from "lib0/encoding";

import { Random } from "./random";
import type { Json } from "./runner";
import type { Replica, YAnswer, YEdit, YEngine } from "./yjs";

export type YStep =
  | { replica: number; edits: YEdit[]; together: boolean; mine?: boolean }
  /** What a replica's undo manager does. */
  | { replica: number; undo: "undo" | "redo" | "stop" }
  /** The clock goes on, in milliseconds. */
  | { wait: number }
  /** Any update there was so far, or with `next` the first one this replica was not given. */
  | { replica: number; deliver: number; next?: boolean }
  /** What `from` has and this one lacks. */
  | { replica: number; from: number }
  /** Updates made into one, which is then an update like the others. */
  | { merge: number[] }
  /** An update of what only other programs write, from a client of its own. */
  | { foreign: string }
  /** An update cut to what a replica lacks. */
  | { replica: number; diff: number };

export type YCase = {
  clients: number[];
  gc: boolean[];
  watched?: boolean;
  late?: boolean;
  steps: YStep[];
};

export function readYjsCases(): { name: string; case: YCase }[] {
  const dir = join(import.meta.dir, "../yjs-cases");
  return readdirSync(dir).map((name) => ({
    name,
    case: (JSON.parse(readFileSync(join(dir, name), "utf8")) as { case: YCase }).case,
  }));
}

// Kinds of content nothing here makes: older JSON, subdocuments, hooks, embeds that are no objects.
function foreignUpdate(random: Random): string {
  const encoder = encoding.createEncoder();
  const client = 5_000_000_000 + random.int(1000);
  const count = 1 + random.int(4);
  const root = random.pick(["array", "page", "text"]);
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint(encoder, count);
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, 0);
  let clock = 0;
  for (let i = 0; i < count; i++) {
    const kind = random.pick([2, 3, 5, 7, 8, 9]);
    encoding.writeUint8(encoder, kind | (i ? 0x80 : 0));
    if (i) {
      encoding.writeVarUint(encoder, client);
      encoding.writeVarUint(encoder, clock - 1);
    } else {
      encoding.writeVarUint(encoder, 1);
      encoding.writeVarString(encoder, root);
    }
    let length = 1;
    if (kind === 2) {
      length = 1 + random.int(3);
      encoding.writeVarUint(encoder, length);
      for (let n = 0; n < length; n++)
        encoding.writeVarString(
          encoder,
          random.pick(["undefined", "null", '{"a": 1}', "[2,3]", '"x"']),
        );
    } else if (kind === 3) encoding.writeVarUint8Array(encoder, new Uint8Array([1, 2]));
    else if (kind === 5)
      encoding.writeVarString(encoder, random.pick(["null", "3", '"embed"', '{"image": "a"}']));
    else if (kind === 7) {
      const type = random.pick([0, 1, 2, 3, 4, 5, 6]);
      encoding.writeVarUint(encoder, type);
      if (type === 3 || type === 5) encoding.writeVarString(encoder, "own");
    } else if (kind === 8) {
      length = 1 + random.int(3);
      encoding.writeVarUint(encoder, length);
      for (let n = 0; n < length; n++)
        encoding.writeAny(
          encoder,
          random.pick<unknown>([undefined, 5n, { b: 1, "1": [null] }, 0.1]) as never,
        );
    } else {
      encoding.writeVarString(encoder, "guid");
      encoding.writeAny(
        encoder,
        random.pick<unknown>([
          {},
          { gc: false },
          { gc: true, autoLoad: true, more: 1 },
          { meta: { a: [1] }, autoLoad: false },
          { meta: null, gc: null },
        ]) as never,
      );
    }
    clock += length;
  }
  encoding.writeVarUint(encoder, 0);
  return Buffer.from(encoding.toUint8Array(encoder)).toString("hex");
}

const words = [
  "a",
  "b",
  "word",
  "two words",
  " ",
  "\n",
  "é",
  "日本",
  "😀",
  "a😀b",
  "\ud83d",
  "\ude00",
  "x\ud83d",
];
const names = ["paragraph", "heading", "list", "p"];
const attributeNames = ["bold", "italic", "link", "level", "1", "0", "é"];

const plainWords = words.filter((word) => !/[\ud800-\udfff]/.test(word));

export class YGenerator {
  readonly words: string[];

  constructor(readonly random: Random) {
    this.words = random.chance(0.4) ? words : plainWords;
  }

  value(depth = 0): Json {
    const { random } = this;
    return random.weighted<() => Json>([
      [4, () => random.pick([true, false, null])],
      [4, () => random.pick([0, 1, -1, 63, 64, -64, 127, 128, 2 ** 31 - 1, 2 ** 31, -(2 ** 31)])],
      [2, () => random.pick([0.5, 0.1, 1e300, 2 ** 53, -1.5, 3.4e38])],
      [4, () => random.pick(this.words)],
      [2, () => ({ $bytes: Array.from({ length: random.int(4) }, () => random.int(256)) })],
      [1, () => ({ $number: random.pick(["-0", "NaN", "Infinity", "-Infinity"]) })],
      [depth ? 0.2 : 1, () => ({ $undefined: true })],
      [1, () => ({ $big: random.pick(["1", "-1", "9007199254740993"]) })],
      [depth < 2 ? 3 : 0, () => this.plain(depth)],
    ])();
  }

  // What JSON has, too.
  plain(depth = 0): Json {
    const { random } = this;
    const own = (): Json =>
      depth < 2 && random.chance(0.3)
        ? this.plain(depth + 1)
        : random.pick([1, "a", true, null, 0.5]);
    if (random.chance(0.4)) return Array.from({ length: random.int(3) }, own);
    return Object.fromEntries(
      random.some(["href", "b", "2", "1", "title"], 0.4).map((key) => [key, own()]),
    );
  }

  attributes(): { [name: string]: Json } {
    const { random } = this;
    const own = () =>
      random.weighted<Json>([
        [6, true],
        [5, null],
        [1, false],
        [2, 1],
        [2, "a"],
        [1, "a\ud83d"],
        [2, { href: "a" }],
        [1, { href: "b" }],
        [1, { href: "a", list: [1] }],
        [1, {}],
      ]);
    return Object.fromEntries(
      random.some(attributeNames.slice(0, 5), 0.3).map((key) => [key, own()]),
    );
  }

  type(depth: number): Json {
    const { random } = this;
    const kind = random.weighted([
      [5, "element"],
      [5, "text"],
      [1, "array"],
      [1, "map"],
      [1, "ytext"],
    ] as const);
    const count = random.int(4);
    const edits = Array.from({ length: count }, () => this.change(kind, depth + 1));
    return { $type: kind, name: random.pick(names), edits: edits as unknown as Json };
  }

  item(depth: number): Json {
    if (depth > 2) return this.value();
    return this.random.chance(0.6) ? this.type(depth) : this.value();
  }

  inserted(depth: number): Json {
    const { random } = this;
    if (random.chance(0.88)) return random.pick(this.words);
    return depth < 2 && random.chance(0.4) ? this.type(depth) : { image: random.pick(["a", "b"]) };
  }

  delta(depth: number): Json {
    const { random } = this;
    const attributes = (): { [name: string]: Json } =>
      random.chance(0.5) ? { attributes: this.attributes() } : {};
    return Array.from({ length: 1 + random.int(5) }, () =>
      random.weighted<() => Json>([
        [4, () => ({ insert: this.inserted(depth), ...attributes() })],
        [2, () => ({ retain: 1 + random.int(5), ...attributes() })],
        [2, () => ({ delete: 1 + random.int(4) })],
      ])(),
    );
  }

  change(kind: string, depth = 0): YEdit {
    const { random } = this;
    const index = random.chance(0.3) ? random.int(3) : random.int(1000);
    const len = random.chance(0.8) ? 1 + random.int(4) : random.int(40);
    const set = (): YEdit => ({
      op: "set",
      name: random.pick(attributeNames),
      value: this.item(depth),
    });
    const unset = (): YEdit => ({ op: "unset", name: random.pick(attributeNames) });
    if (kind === "map") return random.chance(0.75) ? set() : unset();
    const text: [number, () => YEdit][] = [
      [
        8,
        () => ({
          op: "text",
          index,
          value: this.inserted(depth),
          ...(random.chance(0.35) ? { attributes: this.attributes() } : {}),
        }),
      ],
      [4, () => ({ op: "delete", index, len })],
      [5, () => ({ op: "format", index, len, attributes: this.attributes() })],
      [2, () => ({ op: "delta", delta: this.delta(depth) })],
    ];
    const items = () => Array.from({ length: 1 + random.int(3) }, () => this.item(depth));
    const list: [number, () => YEdit][] = [
      [7, () => ({ op: "items", index, items: items() })],
      [2, () => ({ op: "after", index, items: items() })],
      [5, () => ({ op: "delete", index, len })],
    ];
    const attributes: [number, () => YEdit][] = [
      [2, set],
      [1, unset],
    ];
    return random.weighted([
      ...(kind === "list" || kind === "text" || kind === "ytext" ? [] : list),
      ...(kind === "element" || kind === "array" ? [] : text),
      ...attributes,
    ])();
  }

  edit(): YEdit {
    const { random } = this;
    const root = random.weighted([
      [5, "page"],
      [5, "text"],
      [2, "array"],
      [1, "map"],
    ] as const);
    const path = Array.from({ length: root === "text" ? random.int(5) >> 2 : random.int(4) }, () =>
      random.int(1000),
    );
    // Which kind a path ends in is not known here: any change may meet a type it is not for.
    const kind = root === "text" && !path.length ? "ytext" : root === "map" ? "map" : "any";
    let edit: YEdit;
    if (random.chance(0.12)) edit = { op: "read", index: random.int(1000) };
    else if (random.chance(0.06))
      edit = { op: "mark", index: random.int(1000), assoc: random.pick([-1, -1, 0, 1]) };
    else {
      edit = this.change(
        !path.length && root !== "text" ? (root === "map" ? "map" : "element") : kind,
      );
      if (random.chance(0.01)) edit = { ...edit, wild: true };
    }
    return { ...edit, root, path };
  }
}

// A long text written all over: more search markers than are kept.
export function longCase(random: Random, generator: YGenerator): YCase {
  const start = Array.from({ length: 300 }, () => random.pick(["word", "two words", "a", "\n"]));
  const at = { root: "text", path: [] };
  let index = 0;
  const steps = Array.from({ length: 120 + random.int(120) }, (): YStep => {
    index = random.chance(0.3) ? random.int(5000) : Math.max(0, index + random.int(60) - 30);
    const own = generator.change("ytext");
    const edit = random.chance(0.7) ? { op: "text", index, value: "b" } : { ...own, index };
    return { replica: 0, edits: [{ ...edit, ...at }], together: false };
  });
  const first = { op: "text", index: 0, value: start.join(""), ...at };
  return {
    clients: [7],
    gc: [true],
    steps: [{ replica: 0, edits: [first], together: false }, ...steps],
  };
}

export function yjsCase(seed: number): YCase {
  const random = new Random(seed);
  const generator = new YGenerator(random);
  if (random.chance(0.01)) return longCase(random, generator);
  const count = 1 + random.int(4);
  const clients = Array.from({ length: count }, (_, i) =>
    random.chance(0.5) ? i + 1 : random.int(2 ** 32),
  );
  if (count > 1 && random.chance(0.03)) clients[1] = clients[0]!;
  const gc = clients.map(() => true);
  if (random.chance(0.1)) gc[0] = false;
  // Everyone at the same few places at once.
  const clash = count > 1 && random.chance(0.15);
  // Long runs in one text are what search markers and joined items need.
  const typing = random.chance(0.3) ? generator.edit() : null;
  const undoes = random.chance(0.5);
  const steps = Array.from({ length: 2 + random.int(random.pick([8, 30, 80])) }, (): YStep => {
    const replica = random.int(count);
    return random.weighted<() => YStep>([
      [
        10,
        () => ({
          replica,
          edits: Array.from({ length: random.chance(0.7) ? 1 : 1 + random.int(6) }, () => {
            if (clash && random.chance(0.8))
              return {
                op: random.chance(0.9) ? "text" : "delete",
                index: random.int(4),
                len: 1,
                value: random.pick(["a", "b", "cd"]),
                root: "text",
                path: [],
              };
            const edit = generator.edit();
            return typing && random.chance(0.8)
              ? { ...generator.change("ytext"), root: "text", path: [] }
              : edit;
          }),
          together: random.chance(0.5),
          mine: random.chance(0.75),
        }),
      ],
      [
        undoes ? 4 : 0,
        () => ({ replica, undo: random.pick(["undo", "undo", "undo", "redo", "redo", "stop"]) }),
      ],
      [undoes ? 2 : 0, () => ({ wait: random.pick([1, 100, 499, 500, 1000]) })],
      [count > 1 ? 4 : 0.3, () => ({ replica, deliver: random.int(1000) })],
      [count > 1 ? 6 : 0, () => ({ replica, deliver: 0, next: true })],
      [count > 1 ? 1.5 : 0, () => ({ replica, from: random.int(count) })],
      [1, () => ({ merge: Array.from({ length: 1 + random.int(4) }, () => random.int(1000)) })],
      [0.7, () => ({ replica, diff: random.int(1000) })],
      [0.15, () => ({ foreign: foreignUpdate(random) })],
    ])();
  });
  const late = !undoes && random.chance(0.3);
  return { clients, gc, steps, late, watched: !late && random.chance(0.3) };
}

export type YResult = {
  answers: Json[];
  /**
   * What the replicas have in common in the end: all bytes, or what the document holds, where only
   * which deleted items are collected depends on the order the deletions came in. Null where Yjs's own
   * need not agree: a client id was used twice, or half a surrogate pair was split off, which others
   * cannot know.
   */
  converged: "bytes" | "content" | "nothing" | null;
};

// The names of a map come in the order each replica first had them, so they are sorted here.
function contentOf(replica: Replica): Json {
  const text = (value: Json) => JSON.stringify(value);
  const read = (root: string, path: number[]): Json => {
    const { values, vector } = replica.edit(
      [{ op: "read", index: 0, root, path }],
      false,
      false,
      0,
    );
    const [names, list, ...rest] = values[0] as [[string, Json][], Json[], ...Json[]];
    // The types in it, as `path` numbers them.
    const isType = (value: Json) => typeof value === "string" && / \d+ \d+$/.test(value);
    const flat = list.map((own) => (Array.isArray(own) ? own[0]! : own));
    const held = [...flat, ...names.map(([, value]) => value)].filter(isType);
    const own: Json = [vector, [...names].sort((a, b) => (a[0] < b[0] ? -1 : 1)), list, rest];
    if (path.length > 5) return own;
    const inner = held.map((name, i): Json => [name, read(root, [...path, i])]);
    return [own, [...inner].sort((a, b) => (text(a) < text(b) ? -1 : 1))];
  };
  return ["page", "text", "array", "map"].map((root) => read(root, []));
}

/** `engines` are the replicas' in turn; the first also does what needs no document. */
export function runYjs(engines: YEngine[], test: YCase): YResult {
  const { clients, gc, steps, watched = false, late = false } = test;
  let now = 1_000_000;
  const [tool] = engines as [YEngine];
  const answers: Json[] = [];
  const updates: string[] = [];
  const given = clients.map(() => new Set<number>());
  const replicas: Replica[] = clients.map((client, i) =>
    engines[i % engines.length]!.open(client, { gc: gc[i]!, watched, late }),
  );
  const pairs = /[\ud800-\udfff]|\\ud[89a-f]/.test(JSON.stringify(steps));
  let clean = new Set(clients).size === clients.length && gc.every(Boolean) && !pairs;
  const take = (answer: YAnswer) => {
    answers.push(answer as unknown as Json);
    if (answer.error || answer.changed) clean = false;
    for (const { update } of answer.updates) updates.push(update);
  };
  const tried = (run: () => string): string | null => {
    let out: string | null = null;
    try {
      out = run();
    } catch {
      // Both have to refuse it.
    }
    answers.push(out);
    return out;
  };
  const pull = (to: number, from: number) => {
    const since = tried(() => replicas[from]!.since(vectors[to]!));
    // The same from the whole of it, where what was typed in turns is one struct.
    tried(() => tool.diff(replicas[from]!.since(null), vectors[to]!));
    if (since === null) return;
    updates.push(since);
    takeFrom(to, replicas[to]!.apply(since, now));
  };
  const vectors = clients.map(() => "00");
  const takeFrom = (replica: number, answer: YAnswer) => {
    vectors[replica] = answer.vector;
    take(answer);
  };
  try {
    for (const step of steps) {
      if ("wait" in step) now += step.wait;
      else if ("undo" in step) takeFrom(step.replica, replicas[step.replica]!.undo(step.undo, now));
      else if ("foreign" in step) updates.push(step.foreign);
      else if ("merge" in step) {
        if (!updates.length) continue;
        const own = step.merge.map((at) => updates[at % updates.length]!);
        const merged = tried(() => tool.merge(own));
        if (merged !== null) {
          updates.push(merged);
          tried(() => tool.vectorOf(merged));
          tried(() => tool.fromV2(merged));
        }
      } else if ("edits" in step)
        takeFrom(
          step.replica,
          replicas[step.replica]!.edit(step.edits, step.together, step.mine ?? false, now),
        );
      else if ("from" in step) pull(step.replica, step.from);
      else if ("diff" in step) {
        if (!updates.length) continue;
        const own = updates[step.diff % updates.length]!;
        const cut = tried(() => tool.diff(own, vectors[step.replica]!));
        if (cut !== null) updates.push(cut);
      } else {
        const own = given[step.replica]!;
        let at = updates.length ? step.deliver % updates.length : -1;
        if (step.next) at = updates.findIndex((_, i) => !own.has(i));
        if (at < 0) continue;
        own.add(at);
        takeFrom(step.replica, replicas[step.replica]!.apply(updates[at]!, now));
      }
    }
    for (let round = 0; round < 2; round++)
      for (let to = 0; to < clients.length; to++)
        for (let from = 0; from < clients.length; from++) if (from !== to) pull(to, from);
    const states = replicas.map((replica) => tried(() => replica.since(null)));
    if (!clean) return { answers, converged: null };
    if (new Set(states).size === 1) return { answers, converged: "bytes" };
    const contents = new Set(replicas.map((replica) => JSON.stringify(contentOf(replica))));
    return { answers, converged: contents.size === 1 ? "content" : "nothing" };
  } finally {
    for (const replica of replicas) replica.close();
  }
}

export type YDifference = { case: YCase; at: number; want: Json; got: Json };

export function compareYjs(
  reference: YEngine,
  engines: YEngine[],
  test: YCase,
): YDifference | null {
  const want = runYjs([reference], test).answers;
  let got: Json[];
  try {
    got = runYjs(engines, test).answers;
  } catch (error) {
    // A panic, which is a bug whatever was asked.
    return { case: test, at: -1, want: null, got: (error as Error).message };
  }
  for (let at = 0; at < Math.max(want.length, got.length); at++)
    if (JSON.stringify(want[at]) !== JSON.stringify(got[at]))
      return { case: test, at, want: want[at] ?? null, got: got[at] ?? null };
  return null;
}

const without = <T>(items: T[], at: number, count: number): T[] =>
  items.filter((_, i) => i < at || i >= at + count);
const replaced = <T>(items: T[], at: number, item: T): T[] =>
  items.map((own, i) => (i === at ? item : own));

export function shrinkYjs(reference: YEngine, engines: YEngine[], found: YDifference): YDifference {
  let best = found;
  const attempt = (test: YCase): boolean => {
    let next: YDifference | null;
    try {
      next = compareYjs(reference, engines, test);
    } catch {
      return false;
    }
    if (next) best = next;
    return !!next;
  };
  const drop = <T>(read: () => T[], write: (kept: T[]) => YCase) => {
    for (let size = Math.max(1, read().length >> 1); size >= 1;) {
      let done = false;
      for (let at = 0; at < read().length && !done; at += size)
        done = attempt(write(without(read(), at, size)));
      if (!done) size >>= 1;
    }
  };
  for (let before = ""; before !== JSON.stringify(best.case);) {
    before = JSON.stringify(best.case);
    drop(
      () => best.case.steps,
      (steps) => ({ ...best.case, steps }),
    );
    for (let i = 0; i < best.case.steps.length; i++) {
      const own = () => (best.case.steps[i] as { edits: YEdit[] }).edits;
      if (!("edits" in best.case.steps[i]!)) continue;
      drop(own, (edits) => ({
        ...best.case,
        steps: replaced(best.case.steps, i, { ...best.case.steps[i]!, edits } as YStep),
      }));
      for (let e = 0; e < own().length; e++)
        for (const name of ["attributes", "path", "items", "delta"]) {
          const list = () => own()[e]![name];
          const put = (value: Json) => ({
            ...best.case,
            steps: replaced(best.case.steps, i, {
              ...best.case.steps[i]!,
              edits: replaced(own(), e, { ...own()[e]!, [name]: value }),
            } as YStep),
          });
          if (Array.isArray(list()))
            drop(
              () => list() as Json[],
              (kept) => put(kept),
            );
          else if (list())
            drop(
              () => Object.entries(list() as { [key: string]: Json }),
              (kept) => put(Object.fromEntries(kept)),
            );
        }
    }
  }
  return best;
}
