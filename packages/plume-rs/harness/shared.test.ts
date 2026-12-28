import { describe, expect, test } from "bun:test";

import { anyJson, attributeValue } from "./attributes";
import { sharedPlume } from "./gate-shared";
import { sharedCase } from "./generate-shared";
import { nativePlume, runPair } from "./intents";
import type { PlumeEngine } from "./intents";
import { nativeEngine, requireLibrary } from "./native";
import { encode } from "./peer";
import { mixSeed, Random } from "./random";
import { knownFor, wrongCases } from "./room-cases";
import { DISAGREE, judgeRoom, roomOf } from "./rooms";
import type { Room } from "./rooms";

console.warn = () => {};

describe("a page in Yjs, in the native engine", async () => {
  const native = nativeEngine(requireLibrary());
  const own = nativePlume(native);
  const reference = await sharedPlume("plume");
  const { Y, hashOfJSON } = reference.plume.shared!;

  const page = (write: (doc: InstanceType<typeof Y.Doc>) => void, client = 9) => {
    const doc = new Y.Doc();
    doc.clientID = client;
    doc.transact(() => write(doc));
    return { doc, state: encode(Y.encodeStateAsUpdate(doc)) };
  };
  const line = (...texts: string[]) => {
    const made = new Y.XmlElement("paragraph");
    made.insert(
      0,
      texts.map((text) => new Y.XmlText(text)),
    );
    return made;
  };

  test("gives marks the names JavaScript gives them", () => {
    const attrs = { id: { default: null }, data: { default: null } };
    const schema = {
      nodes: { doc: { content: "text*" }, text: {} },
      marks: { comment: { attrs, excludes: "" }, é漢: { attrs, excludes: "" }, bold: {} },
    };
    const random = new Random(5);
    const marks = Array.from({ length: 20_000 }, () => {
      const id = attributeValue(random, "id");
      const more = { id, data: random.chance(0.1) ? undefined : anyJson(random, 4) };
      return { type: random.pick(["comment", "é漢"]), attrs: random.chance(0.5) ? more : { id } };
    });
    const answer = native.call("markNames", JSON.stringify({ schema, marks }));
    const { Schema } = reference.plume.model;
    const known = new Schema(schema);
    const names = marks.map((json) => {
      const mark = known.markFromJSON(json);
      return `${mark.type.name}--${hashOfJSON(mark.toJSON())}`;
    });
    expect(new Set(names).size).toBeGreaterThan(2500);
    expect(JSON.parse(answer)).toEqual(names);
    const plain = { schema, marks: [{ type: "bold" }] };
    expect(native.call("markNames", JSON.stringify(plain))).toBe('["bold"]');
  });

  test("answers what is done on shared pages as the JavaScript host does, byte for byte", () => {
    let calls = 0;
    for (let i = 0; i < 700; i++) {
      const seed = mixSeed(2028, i);
      const ran = runPair(reference, own, sharedCase(seed));
      calls += ran.calls;
      expect({ seed, difference: ran.difference }).toEqual({ seed, difference: null });
    }
    expect(calls).toBeGreaterThan(30_000);
  });

  const engines = { plume: reference, native: own };
  const judge = (room: Room) => judgeRoom(engines, room);

  test("ends rooms of the web editor and both engines with one page", () => {
    let together = 0;
    for (let i = 0; i < 250; i++) {
      const seed = mixSeed(2029, i);
      const room = roomOf(seed);
      const verdict = judge(room);
      const { own: ran, fault } = verdict;
      if (ran.end === "bytes" || ran.end === "content") together++;
      if (!fault || (fault !== DISAGREE && knownFor(room, verdict, judge))) continue;
      throw new Error(`Seed ${seed}: ${fault}`);
    }
    // The others are read-only, or an engine threw: README, "Rooms".
    expect(together).toBeGreaterThan(210);
  });

  test("ends the rooms that were kept as they should end", () => {
    expect(wrongCases(judge)).toEqual([]);
  });

  test("does not open under a client id the page has, or without one", () => {
    const { state } = page((doc) => doc.getXmlFragment("default").insert(0, [line("one")]));
    const open = (engine: PlumeEngine, client?: number) =>
      engine.open("standard", { state, client }, { client: client ?? 0 });
    expect(open(own, 9)).toContain("the page has the client 9 already");
    expect(open(own)).toContain("needs `client`");
    expect(open(own, -1)).toContain("needs `client`");
    expect(JSON.parse(open(own, 10))).toMatchObject({ editable: true, reason: null, yjs: [] });
    // Yjs itself says nothing: it goes on under another id.
    const doc = new Y.Doc();
    doc.clientID = 9;
    Y.applyUpdate(doc, new Uint8Array(Buffer.from(state, "base64")));
    expect(doc.clientID).not.toBe(9);
  });

  test("joins two texts side by side no more than JavaScript does", () => {
    // Its author does, and is not let in again: whoever opens the page leaves them.
    const { state } = page((doc) => doc.getXmlFragment("default").insert(0, [line("one", " two")]));
    for (const client of [9, 10]) {
      const check = own.check("standard", { state, client });
      expect(check).toBe(reference.check("standard", { state, client }));
      expect(check).toBe('{"ok":true}');
    }
  });

  test("takes a page that was cut short, or is none, as an error", () => {
    const { state } = page((doc) => doc.getXmlFragment("default").insert(0, [line("one")]));
    const bytes = Buffer.from(state, "base64");
    for (let length = 1; length < bytes.length; length++) {
      const cut = bytes.subarray(0, length).toString("base64");
      const answers = [reference, own].map((engine) =>
        engine.open("standard", { state: cut, client: 5 }, { client: 5 }).startsWith('{"error"'),
      );
      expect({ length, answers }).toEqual({ length, answers: [answers[0]!, answers[0]!] });
    }
    for (const state of ["*", "abc", "====", "AAA"])
      expect(own.open("standard", { state, client: 5 }, { client: 5 })).toContain("not base64");
  });
});
