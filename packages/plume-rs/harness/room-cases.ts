// Rooms that ended apart. `bun test` runs every one: it ends well now, or it is in KNOWN.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Room, Verdict } from "./rooms";

export type RoomCase = { about: string; fault: string; room: Room };

type Turn = Room["turns"][number];

// Filed, and not mended yet. What is here does not fail a run that finds it again, and is told by every run.
// `cases` still have to end so: when one does not, the entry goes. Another cause is not to hide behind it:
// `takes` says which turns bring it about, and a room that ends the same without them is not this; `as` what of
// the documents is not to be looked at, and a room where they differ in more is not this.
export type Known = {
  cases: readonly string[];
  why: string;
  takes?: (turn: Turn) => boolean;
  as?: (document: string) => string;
};

const says = (turn: Turn, what: RegExp) => "who" in turn && what.test(JSON.stringify(turn));

export const KNOWN: readonly Known[] = [
  {
    cases: ["held-back-in-the-web-editor"],
    why: "yjs#851 in released web editors: two updates that came out of order wait for each other until the next one comes",
    takes: (turn) => "from" in turn && turn.seed !== undefined,
  },
  {
    cases: ["emptied-while-updates-were-missing"],
    why: "a container that is empty when a missing update comes stays hidden in that copy until the page is opened again",
    takes: (turn) => "from" in turn && turn.seed !== undefined,
  },
  {
    cases: ["caret-put-back-in-an-emoji", "caret-put-back-in-an-emoji-2"],
    why: "a caret the binding puts back where the page did not change (an undo, someone else's update) stays inside a character",
    takes: (turn) => "from" in turn || says(turn, /z"|"undo"|"redo"/i),
  },
  {
    cases: ["undo-between-others", "undo-between-others-2"],
    why: "yjs#857: an undo puts a line back in another order for everyone else",
    takes: (turn) => says(turn, /z"|"undo"|"redo"/i),
  },
];

const dir = join(import.meta.dir, "../room-cases");

export function writeRoomCase(name: string, made: RoomCase): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.json`);
  writeFileSync(path, `${JSON.stringify(made, null, 1)}\n`);
  Bun.spawnSync([process.execPath, "fmt", path]);
  return path;
}

export function readRoomCases(): ({ name: string } & RoomCase)[] {
  mkdirSync(dir, { recursive: true });
  const files = readdirSync(dir).filter((name) => name.endsWith(".json"));
  return files.sort().map((file) => ({
    name: file.slice(0, -5),
    ...(JSON.parse(readFileSync(join(dir, file), "utf8")) as RoomCase),
  }));
}

type Judge = (room: Room) => Verdict;

export function knownFor(room: Room, { fault, own }: Verdict, judge: Judge): Known | undefined {
  const cases = readRoomCases();
  return KNOWN.find(({ cases: names, takes, as }) => {
    if (!cases.some((each) => names.includes(each.name) && each.fault === fault)) return false;
    if (as && !(own.page && own.documents.every((text) => as(text) === as(own.page!))))
      return false;
    if (!takes) return true;
    const turns = room.turns.filter((turn) => !takes(turn));
    return turns.length < room.turns.length && judge({ ...room, turns }).fault !== fault;
  });
}

// The cases that do not end as they should: well, or for a known one as it did.
export function wrongCases(judge: Judge): string[] {
  const cases = readRoomCases();
  const known = new Set(KNOWN.flatMap((own) => own.cases));
  const wrong = cases.flatMap(({ name, fault, room }) => {
    const now = judge(room).fault;
    if (!known.has(name)) return now === null ? [] : [`room-cases/${name}.json: ${now}`];
    return now === fault
      ? []
      : [`${name} is in KNOWN and ends with ${now ?? "one page"}: take it out`];
  });
  const lost = [...known].filter((own) => !cases.some(({ name }) => name === own));
  return [...wrong, ...lost.map((own) => `${own} is in KNOWN and has no case`)];
}
