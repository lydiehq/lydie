// Made-up work on a shared page: what `generate-intents.ts` makes, with someone in the web editor beside
// it.
import { intentCase, schemaOf } from "./generate-intents";
import type { PlumeCase, PlumeOp } from "./intents";
import { JOINED, TYPED } from "./peer";
import type { PeerEdit } from "./peer";
import { mixSeed, Random } from "./random";
import type { Json } from "./runner";

// Someone empties a container, and the line it is shown with is selected while they write on.
function emptiedContainer(random: Random): PlumeOp[] {
  const block = random.int(40);
  const seed = () => random.int(2 ** 31);
  return [
    { do: "peer", edit: "empty", seed: seed() },
    { do: "deliver", to: "both" },
    { do: "select", anchor: [block, 0], head: [block, 0], blocks: true },
    { do: "peer", edit: random.pick(["type", "raw"] as const), seed: seed() },
    { do: "deliver", to: "both" },
    { do: "intent", intent: { type: "key", key: "Backspace" } },
  ];
}

// A caret between two characters that someone else makes one of: it is not to be left inside. The session sees to that
// for their change; where an undo puts the caret back, only the binding does.
export function joinedCase(seed: number): PlumeCase {
  const random = new Random(mixSeed(seed, 8));
  const { words, caret } = random.pick(JOINED);
  const before = random.pick(["", "a", "see "]);
  const line: Json = {
    type: "paragraph",
    content: [{ type: "text", text: before + words + random.pick(["", " end"]) }],
  };
  const list: Json = { type: "bulletList", content: [{ type: "listItem", content: [line] }] };
  const at = before.length + caret;
  const key = (name: string): PlumeOp => ({ do: "intent", intent: { type: "key", key: name } });
  const isUndone = random.chance(0.75);
  const anchor = !isUndone && random.chance(0.3) ? 0 : at;
  return {
    definition: random.pick(["standard", "lydie", "hosted", "hosted commented"]),
    doc: {
      type: "doc",
      content: [random.pick([line, list, { type: "blockquote", content: [line] }])],
    },
    open: { mac: true },
    ops: [
      { do: "select", anchor: [0, anchor], head: [0, at] },
      ...(isUndone ? [{ do: "type", text: TYPED } satisfies PlumeOp] : []),
      { do: "peer", edit: "join", seed: 0 },
      { do: "deliver", to: "phone" },
      ...(isUndone ? [key("Mod-z")] : []),
      random.pick<PlumeOp>([{ do: "type", text: "x" }, key("Backspace")]),
    ],
    shared: { client: random.pick([5, 4_000_000_000]), focused: true },
  };
}

// Something is selected on a small page, others change what is around it, and it is used: a random walk on a page of
// any size seldom has the two meet.
export function heldCase(seed: number): PlumeCase {
  if (new Random(mixSeed(seed, 9)).chance(0.05)) return joinedCase(seed);
  const random = new Random(mixSeed(seed, 6));
  const definition = random.pick(["standard", "lydie", "hosted", "hosted commented"]);
  const { nodes } = schemaOf(definition);
  const has = (names: string[]) => names.filter((name) => nodes[name]);
  // Few words, so that lines say the same.
  const line = (): Json => {
    const text = random.pick(["", "a", "a", "b", "ab", "one two", "one three", "a😀b"]);
    return { type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) };
  };
  const some = (make: () => Json) => Array.from({ length: 1 + random.int(3) }, make);
  const list = (deep: number): Json => {
    const type = random.pick(["bulletList", "orderedList", "taskList"]);
    const item = (): Json => ({
      type: type === "taskList" ? "taskItem" : "listItem",
      content: [line(), ...(deep && random.chance(0.3) ? [list(deep - 1)] : [])],
    });
    return { type, content: some(item) };
  };
  const block = (deep: number): Json =>
    random.weighted<() => Json>([
      [5, line],
      [2, () => ({ type: random.pick(has(["horizontalRule", "embed"])) })],
      [deep ? 3 : 0, () => list(deep - 1)],
      [
        deep ? 3 : 0,
        () => ({
          type: random.pick(has(["blockquote", "callout"])),
          content: some(() => block(deep - 1)),
        }),
      ],
    ])();
  const table = (): Json => {
    const width = 1 + random.int(3);
    const cell = (): Json => ({ type: "tableCell", content: [line()] });
    const row = (): Json => ({ type: "tableRow", content: Array.from({ length: width }, cell) });
    return { type: "table", content: some(row) };
  };
  // Of objects and one line: once that is gone there is no place for a caret.
  const isBare = random.chance(0.1);
  const content = isBare
    ? [{ type: "horizontalRule" }, line(), { type: "horizontalRule" }]
    : some(() => block(2));
  const isGrid = !isBare && nodes.table && random.chance(0.25);
  if (isGrid) content.unshift(table());
  if (!isBare && random.chance(0.5)) content.push(...some(() => block(2)));

  const seeded = () => random.int(2 ** 31);
  const key = (name: string): PlumeOp => ({ do: "intent", intent: { type: "key", key: name } });
  const select = (): PlumeOp => {
    const first = random.int(8);
    const [anchor, head] = random.pick([
      [first, first + random.int(4)],
      [first + random.int(4), first],
    ]) as [number, number];
    return random.weighted<() => PlumeOp>([
      [5, () => ({ do: "select", anchor: [anchor, 0], head: [head, 0], blocks: true })],
      // Cells where they are, or an object.
      [isGrid ? 6 : 2, () => ({ do: "select", anchor: [anchor, 0], head: [head, -1] })],
      [
        3,
        () => {
          const offset = random.int(5);
          return { do: "select", anchor: [first, offset], head: [first, offset] };
        },
      ],
    ])();
  };
  const theirs = (): PlumeOp[] => [
    {
      do: "peer",
      edit: random.weighted<PeerEdit>([
        [3, "empty"],
        [3, "fill"],
        [3, "move"],
        [3, "swap"],
        [2, "stray text"],
        [2, "stray block"],
        [4, "odd"],
        [2, "seam"],
        [1, "tidy"],
        [2, "type"],
        [3, "raw"],
        [1, "steps"],
        [1, "undo"],
      ]),
      seed: seeded(),
    },
    // Else it meets what the person does next.
    ...random.some<PlumeOp>(
      [{ do: "deliver", to: random.pick(["phone", "phone", "both"] as const) }],
      0.8,
    ),
  ];
  const used = (): PlumeOp =>
    random.pick([
      { do: "command", name: "bold" },
      key("Backspace"),
      key("Mod-z"),
      key("Enter"),
      { do: "type", text: "x" },
      { do: "command", name: "moveBlock", args: { direction: random.pick(["up", "down"]) } },
    ]);
  const round = (): PlumeOp[] => [
    ...(random.chance(0.4) ? theirs() : []),
    select(),
    ...Array.from({ length: 1 + random.int(4) }, theirs).flat(),
    ...(random.chance(0.5) ? [used()] : []),
    ...(random.chance(0.4)
      ? ([
          { do: "peer", edit: "tidy", seed: 0 },
          { do: "deliver", to: "both" },
        ] satisfies PlumeOp[])
      : []),
  ];
  return {
    definition,
    doc: { type: "doc", content },
    open: { mac: true },
    ops: Array.from({ length: 1 + random.int(3) }, round).flat(),
    shared: {
      client: random.pick([5, 4_000_000_000]),
      ...(random.chance(0.8) ? { focused: true } : {}),
      ...(random.chance(0.15) ? { unguarded: true } : {}),
      ...(random.chance(0.2) ? { as: random.pick(["late", "gap"] as const) } : {}),
    },
  };
}

export function sharedCase(seed: number, most = 24): PlumeCase {
  if (new Random(mixSeed(seed, 7)).chance(0.05)) return heldCase(seed);
  const random = new Random(seed ^ 0x5bd1e995);
  const made = intentCase(seed, most);
  const wild = random.chance(0.2);
  const seeded = () => random.int(2 ** 31);
  const undo = (redo: boolean): PlumeOp =>
    random.chance(0.6)
      ? { do: "intent", intent: { type: "key", key: redo ? "Mod-Shift-z" : "Mod-z" } }
      : {
          do: "command",
          name: redo ? "redo" : "undo",
          ...(random.chance(0.15) ? { block: random.int(40) } : {}),
        };
  const own = (): PlumeOp =>
    random.weighted<() => PlumeOp>([
      [6, () => ({ do: "peer", edit: "type", seed: seeded() })],
      [6, () => ({ do: "peer", edit: "steps", seed: seeded() })],
      [2, () => ({ do: "peer", edit: random.pick(["undo", "undo", "redo"]), seed: 0 })],
      [5, () => ({ do: "peer", edit: wild ? "wild" : "raw", seed: seeded() })],
      [
        16,
        () => ({
          do: "deliver",
          to: random.pick(["phone", "both", "both", "web"]),
          ...(random.chance(0.2) ? { scrambled: seeded() } : {}),
        }),
      ],
      [8, () => undo(false)],
      [4, () => undo(true)],
      [4, () => ({ do: "presence", seed: seeded() })],
      [2, () => ({ do: "focus", on: random.chance(0.7) })],
      [2, () => ({ do: "tick", ms: random.pick([10_000, 15_000, 30_000]) })],
      [3, () => ({ do: "wait", ms: random.pick([10, 440, 460, 500, 2000]) })],
      [5, () => ({ do: "comment", seed: seeded() })],
      [4, () => ({ do: "prepend", seed: seeded() })],
      [1, () => ({ do: "peer", edit: "old", seed: 0 })],
    ])();
  const ops = made.ops.flatMap((op) => (random.chance(0.6) ? [op, own()] : [op]));
  // By a source of its own, so that every other seed gives what it gave.
  const rare = new Random(mixSeed(seed, 4));
  if (rare.chance(0.03)) ops.splice(rare.int(ops.length + 1), 0, ...emptiedContainer(rare));
  const definition =
    made.definition.startsWith("hosted") && random.chance(0.6)
      ? "hosted commented"
      : made.definition;
  return {
    ...made,
    definition,
    ops,
    shared: {
      // Before the web editor's in the order of clients, and after.
      client: random.pick([5, 4_000_000_000]),
      ...(wild && random.chance(0.5) ? { unguarded: true } : {}),
      ...(random.chance(0.5) ? { user: { name: "Maya", color: "#336699" } } : {}),
      ...(random.chance(0.7) ? { focused: true } : {}),
      ...(random.chance(0.3) ? { as: random.pick(["v2", "updates", "late", "gap"] as const) } : {}),
    },
  };
}

// Reading the page or showing it fails for a while, and someone writes meanwhile and after it.
export function failingCase(seed: number): PlumeCase {
  const random = new Random(mixSeed(seed, 2));
  const made = sharedCase(seed);
  const written = (): PlumeOp[] => [
    { do: "peer", edit: random.pick(["type", "raw"] as const), seed: random.int(2 ** 31) },
    { do: "deliver", to: random.pick(["phone", "both"] as const) },
  ];
  const { ops } = made;
  const from = random.int(ops.length + 1);
  const to = from + random.int(Math.min(6, ops.length - from + 1));
  const what = random.pick(["reads", "reads", "shows"] as const);
  // Nobody is told of a lock on an unguarded page.
  const { unguarded: _, ...shared } = made.shared!;
  return {
    ...made,
    shared,
    ops: [
      ...ops.slice(0, from),
      { do: "fail", what },
      ...written(),
      ...ops.slice(from, to),
      { do: "type", text: "n" },
      { do: "fail", what: "" },
      { do: "type", text: "n" },
      ...ops.slice(to),
      ...written(),
      { do: "type", text: "n" },
    ],
  };
}
