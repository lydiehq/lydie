// `bun harness/fuzz-rooms.ts [--minutes 2] [--seed s]`: made-up rooms of the web editor, the JavaScript
// engine and the native one, which all have to end with the same page.
import { parseArgs } from "node:util";

import { jsPlume, nativePlume } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { loadPlume } from "./plume";
import { mixSeed } from "./random";
import { compareRoom, roomOf, shrinkRoom } from "./rooms";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "2" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
    keep: { type: "string", default: "3" },
  },
});
console.warn = () => {};
const engines = {
  plume: jsPlume("plume", await loadPlume([], [], {})),
  native: nativePlume(nativeEngine(requireLibrary())),
};
const end = performance.now() + Number(values.minutes) * 60_000;
const count = {
  rooms: 0,
  turns: 0,
  updates: 0,
  bytes: 0,
  content: 0,
  threw: 0,
  apart: 0,
  faults: 0,
};
const about = new Map<string, number>();
for (let i = 0; performance.now() < end; i++) {
  const seed = mixSeed(Number(values.seed), i);
  const room = roomOf(seed);
  const { own, fault } = compareRoom(engines, room);
  count.rooms++;
  count.turns += room.turns.length;
  count.updates += own.sent;
  count[own.end]++;
  if (own.about) {
    const kind = own.about.replace(/\d+|<.*/g, "#").slice(0, 110);
    if (!about.has(kind)) console.error(`seed ${seed}: ${own.about.slice(0, 200)}`);
    about.set(kind, (about.get(kind) ?? 0) + 1);
  }
  if (!fault || ++count.faults > Number(values.keep)) continue;
  const small = shrinkRoom(engines, room);
  const { fault: found } = compareRoom(engines, small);
  console.error(`seed ${seed}: ${JSON.stringify(small)}`);
  for (const side of ["own", "theirs"] as const)
    console.error(`  ${side} ${JSON.stringify(found![side]).slice(0, 1500)}`);
}
console.log([...about].map(([kind, times]) => `  ${times} × ${kind}`).join("\n"));
console.log(`seed ${values.seed}: ${JSON.stringify(count)}`);
process.exit(count.faults || !count.rooms ? 1 : 0);
