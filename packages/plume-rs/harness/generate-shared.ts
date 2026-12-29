// Made-up work on a shared page: what `generate-intents.ts` makes, with someone in the web editor beside
// it.
import { intentCase } from "./generate-intents";
import type { PlumeCase, PlumeOp } from "./intents";
import { mixSeed, Random } from "./random";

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

export function sharedCase(seed: number, most = 24): PlumeCase {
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
