import { describe, expect, test } from "bun:test";

import { decodeClient, decodeRelay, encode, Reader, Writer } from "./protocol.ts";
import type { ClientMessage } from "./protocol.ts";

const cat = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const uint = (n: number) => new Writer().uint(n).done();
const id = (s: string) => new Writer().id(s).done();

// Varints that are no count: Infinity, NaN, and the first integer a number cannot hold exactly.
const WRONG = {
  Infinity: cat(Array(150).fill(0xff), [1]),
  NaN: cat(Array(150).fill(0x80), [0]),
  "2^53": cat(Array(7).fill(0x80), [0x10]),
};

const payload = new Uint8Array([1, 2, 3]);
const UUID = "0193a7c0-0000-7000-8000-00000000c0de";
const MESSAGES: ClientMessage[] = [
  { type: "hello", history: "h1", since: 7, model: 1, partly: null },
  { type: "hello", history: "h1", since: 7, model: 1, partly: { upTo: UUID, head: 9 } },
  {
    type: "push",
    ref: 3,
    atomic: true,
    items: [
      { doc: "page", update: payload },
      { doc: UUID, update: payload },
      { doc: "page", update: payload },
    ],
    records: [
      { doc: `threads:${UUID}`, op: "resolve", id: "c0", target: "t1", payload },
      { doc: "threads:page", op: "create", id: "c1", target: "t1", payload },
    ],
    models: [{ doc: UUID, model: 1 }],
  },
  { type: "snapshot", doc: "page", covers: 5, state: payload },
  { type: "presence", doc: "page", state: payload },
  { type: "fetch", doc: "page" },
  { type: "ping" },
];

describe("numbers", () => {
  test.each([0, 1, 127, 128, 2 ** 31, 2 ** 32 + 1, Number.MAX_SAFE_INTEGER])("%p survives", (n) => {
    expect(new Reader(uint(n)).uint()).toBe(n);
  });

  test.each([Infinity, NaN, -1, 1.5, 2 ** 53])("%p is not written", (n) => {
    expect(() => new Writer().uint(n)).toThrow();
  });

  test.each(Object.entries(WRONG))("%s is not read, in any field of any message", (_, wrong) => {
    expect(() => new Reader(wrong).uint()).toThrow();
    const fields = {
      code: cat(wrong),
      "hello.since": cat([31, 0], wrong, [1, 0]),
      "hello.model": cat([31, 0, 0], wrong, [0]),
      "hello.partly": cat([31, 0, 0, 1], wrong),
      "hello.partly.head": cat([31, 0, 0, 1, 1], id("page"), wrong),
      "push.ref": cat([32], wrong, [0, 0]),
      "push.flags": cat([32, 1], wrong, [0]),
      "push.items": cat([32, 1, 0], wrong),
      "push.items.doc": cat([32, 1, 0, 1], wrong, [0]),
      "push.items.update": cat([32, 1, 0, 1], id("page"), wrong),
      "push.models.model": cat([32, 1, 4, 0, 1], id("page"), wrong),
      "push.records.op": cat([32, 1, 2, 0, 1], id("threads:page"), wrong),
      "snapshot.covers": cat([33], id("page"), wrong, [1, 0]),
      "snapshot.state": cat([33], id("page"), [1], wrong),
      "presence.state": cat([34], id("page"), wrong),
    };
    for (const [field, bytes] of Object.entries(fields)) {
      expect(() => (decodeClient(bytes), field)).toThrow();
    }
  });
});

describe("a name", () => {
  test("is spelled out once, a UUID in 16 bytes, and comes back as it was", () => {
    const [w, sizes] = [new Writer(), [] as number[]];
    const ids = [UUID, `threads:${UUID}`, "page", UUID, "page", UUID.toUpperCase(), "", UUID];
    for (const each of ids) sizes.push(w.id(each).done().length);
    expect(sizes.map((size, i) => size - (sizes[i - 1] ?? 0))).toEqual([17, 17, 6, 1, 1, 38, 2, 1]);
    for (const each of ["ann", "bob", "ann", "", "bob"]) w.name(each);
    const r = new Reader(w.done());
    expect(ids.map(() => r.id())).toEqual(ids);
    expect(Array.from({ length: 5 }, () => r.name())).toEqual(["ann", "bob", "ann", "", "bob"]);
    r.end();
  });

  test("that was not said yet, or is longer than an id can be, is not read", () => {
    expect(() => new Reader(uint(3)).id()).toThrow();
    expect(() => new Reader(cat(id("a"), uint(4))).id()).not.toThrow();
    const r = new Reader(cat(id("a"), uint(4)));
    r.id();
    expect(() => r.id()).toThrow();
    expect(() => new Reader(uint(1)).name()).toThrow();
    expect(() => new Reader(id("a".repeat(137))).id()).toThrow();
  });
});

describe("a message from a device", () => {
  test("is read as it was written, and no shorter or longer one is", () => {
    for (const message of MESSAGES) {
      const bytes = encode(message);
      expect(decodeClient(bytes)).toEqual(message);
      for (let n = 0; n < bytes.length; n++) {
        expect(() => decodeClient(bytes.subarray(0, n))).toThrow();
      }
      expect(() => decodeClient(cat(bytes, [0]))).toThrow();
    }
  });

  test("a count larger than the bytes that follow is refused before anything is made of it", () => {
    expect(() => decodeClient(cat([32, 1, 0], uint(1000), [0, 0]))).toThrow("too many");
    expect(() => decodeRelay(cat([36], uint(2 ** 40)))).toThrow("too many");
  });

  test("random bytes are read or refused, and never anything else", () => {
    let state = 1;
    const random = (n: number) => {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      return (state >> 8) % n;
    };
    const valid = MESSAGES.map(encode);
    for (let i = 0; i < 20_000; i++) {
      const bytes =
        i % 2
          ? Uint8Array.from({ length: random(60) }, () => random(256))
          : valid[random(valid.length)]!.slice();
      if (i % 2 === 0)
        for (let k = random(4); k >= 0; k--) bytes[random(bytes.length)] = random(256);
      let message: ClientMessage;
      try {
        message = decodeClient(bytes);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        continue;
      }
      const numbers = JSON.stringify(message, (_, v: unknown) =>
        typeof v === "number" && !(Number.isSafeInteger(v) && v >= 0) ? "wrong" : v,
      );
      expect(numbers).not.toContain('"wrong"');
      expect(decodeClient(encode(message))).toEqual(message);
    }
  });
});
