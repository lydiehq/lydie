// `bun harness/fuzz-rooms.ts [--minutes 2] [--seed s] [--real] [--ordered]`: made-up rooms of the web editor,
// the JavaScript engine and the native one, which all have to end with one page (`judgeRoom`). One that does
// not is made smaller and written to room-cases/, and one in which something throws to room-cases/threw/, with
// the stack. `--real`: only what people do; `--ordered`: what each sends arrives in order; `--failing`: reading the
// page or showing it fails for some of them for a while (a library with the feature `faults`); `--javascript`: with
// that engine in the native one's place, for what is not ported.
import { parseArgs } from "node:util";

import { jsPlume, nativePlume } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { loadPlume } from "./plume";
import { mixSeed } from "./random";
import { KNOWN, knownFor, writeRoomCase, writeThrown, wrongCases } from "./room-cases";
import {
  DISAGREE,
  failingRoom,
  isRefusal,
  judgeRoom,
  orderedRoom,
  realRoom,
  roomOf,
  shrinkRoom,
  strayRoom,
} from "./rooms";
import type { Room, RoomEnd, Verdict } from "./rooms";

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "2" },
    rooms: { type: "string", default: "Infinity" },
    seed: { type: "string", default: String(Date.now() % 1e9) },
    // Of each fault.
    keep: { type: "string", default: "3" },
    real: { type: "boolean", default: false },
    ordered: { type: "boolean", default: false },
    failing: { type: "boolean", default: false },
    stray: { type: "boolean", default: false },
    javascript: { type: "boolean", default: false },
  },
});
console.warn = () => {};
const engines = {
  plume: jsPlume("plume", await loadPlume([], [], {})),
  native: values.javascript
    ? jsPlume("plume", await loadPlume([], [], {}))
    : nativePlume(nativeEngine(requireLibrary())),
};
const judge = (room: Room) => judgeRoom(engines, room);
const wrong = wrongCases(judge);

const end = performance.now() + Number(values.minutes) * 60_000;
const count = {
  rooms: 0,
  turns: 0,
  updates: 0,
  bytes: 0,
  content: 0,
  "read-only": 0,
  threw: 0,
};
const faults = new Map<string, number>();
const known = new Map<string, number>();
let broken = 0;
let watched = 0;
let refused = 0;
const errors = new Map<string, { times: number; seed: number }>();
const kindOf = (end: RoomEnd) => end.about!.replace(/\d+|<.*/g, "#").slice(0, 110);
const more = (map: Map<string, number>, name: string) => map.set(name, (map.get(name) ?? 0) + 1);
for (let i = 0; performance.now() < end && i < Number(values.rooms); i++) {
  const seed = mixSeed(Number(values.seed), i);
  let room = roomOf(seed);
  if (values.real) room = realRoom(room);
  if (values.ordered) room = orderedRoom(room);
  if (values.failing) room = failingRoom(room, seed);
  if (values.stray) room = strayRoom(room, seed);
  const verdict = judge(room);
  const { own, theirs, fault } = verdict;
  count.rooms++;
  count.turns += room.turns.length;
  count.updates += own.sent;
  watched += own.watched ?? 0;
  if (own.end !== "apart") count[own.end] += 1;
  if (isRefusal(room, own)) refused++;
  else if (own.end === "threw") {
    const kind = kindOf(own);
    const { times, seed: first } = errors.get(kind) ?? { times: 0, seed };
    errors.set(kind, { times: times + 1, seed: first });
    broken++;
    if (times < Number(values.keep)) {
      const isSame = (verdict: Verdict) =>
        verdict.own.end === "threw" && kindOf(verdict.own) === kind;
      const small = shrinkRoom(engines, room, isSame);
      const end = judge(small).own;
      const path = writeThrown(`${kind.replace(/\W+/g, "-").slice(0, 60)}-${seed}`, {
        about: `Found by the fuzzer, seed ${seed}.`,
        error: end.about!,
        stack: end.stack,
        at: end.at,
        room: small,
        whole: { error: own.about!, stack: own.stack, at: own.at, room },
      });
      console.error(`${path}\n${own.stack}`);
    }
  }
  if (!fault) continue;
  const filed = fault === DISAGREE ? undefined : knownFor(room, verdict, judge);
  if (filed) {
    more(known, filed.why);
    continue;
  }
  more(faults, fault);
  if (faults.get(fault)! > Number(values.keep)) continue;
  const small = shrinkRoom(engines, room, (now) => now.fault === fault);
  const name = `${fault.replace(/\W+/g, "-")}-${seed}`;
  const path = writeRoomCase(name, {
    about: `Found by the fuzzer, seed ${seed}.`,
    fault,
    room: small,
  });
  console.error(`${path}\n  ${JSON.stringify(small)}`);
  if (fault === DISAGREE) console.error(`  ${JSON.stringify({ own, theirs }).slice(0, 3000)}`);
  else for (const text of judgeRoom(engines, small).own.documents) console.error(`  ${text}`);
}

const rate = (times: number) => `${times} (${((100 * times) / count.rooms).toFixed(3)}%)`;
const how = [
  values.real ? "real" : "any",
  values.ordered ? "in order" : "shuffled",
  ...(values.failing ? ["failing"] : []),
  ...(values.stray ? ["stray"] : []),
].join(", ");
console.log(
  `seed ${values.seed}, ${how}: ${count.rooms} rooms, ${count.turns} turns, ${count.updates} updates`,
);
console.log(`  one page: ${rate(count.bytes + count.content)}, to the byte ${count.bytes}`);
console.log(`  read-only, as the page does not fit: ${rate(count["read-only"])}`);
console.log(`  not judged, as an engine threw: ${rate(count.threw)}`);
console.log(`  refused, as the app asked for what no page can hold: ${rate(refused)}`);
console.log(`  blocks stayed selected through someone else's change: ${watched} times`);
for (const [kind, { times, seed }] of errors)
  console.log(`    ${times} × ${kind}, first in ${seed}`);
for (const { why } of KNOWN) console.log(`  KNOWN ${why}: ${rate(known.get(why) ?? 0)}`);
for (const [fault, times] of faults) console.log(`  APART ${fault}: ${rate(times)}`);
for (const text of wrong) console.log(`  WRONG ${text}`);
if (broken) console.log(`  BROKEN, as a peer threw or caught what it should not: ${rate(broken)}`);
process.exit(faults.size || broken || wrong.length || !count.rooms ? 1 : 0);
