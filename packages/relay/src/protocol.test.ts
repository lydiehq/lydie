import { describe, expect, test } from "bun:test";

import { decodeClient, decodeRelay, encode, Reader, Writer } from "./protocol.ts";
import type { ClientMessage } from "./protocol.ts";

const cat = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const uint = (n: number) => new Writer().uint(n).done();
const string = (s: string) => new Writer().string(s).done();

// Varints that are no count: Infinity, NaN, and the first integer a number cannot hold exactly.
const WRONG = {
  Infinity: cat(Array(150).fill(0xff), [1]),
  NaN: cat(Array(150).fill(0x80), [0]),
  "2^53": cat(Array(7).fill(0x80), [0x10]),
};

const payload = new Uint8Array([1, 2, 3]);
const MESSAGES: ClientMessage[] = [
  { type: "hello", history: "h1", since: 7, model: 1 },
  {
    type: "push",
    ref: 3,
    atomic: true,
    items: [{ doc: "page", update: payload }],
    records: [{ doc: "threads:page", op: "create", id: "c1", target: "t1", payload }],
    models: [{ doc: "page", model: 1 }],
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
      "hello.since": cat([27, 0], wrong, [1]),
      "hello.model": cat([27, 0, 0], wrong),
      "push.ref": cat([6], wrong, [0, 0]),
      "push.flags": cat([6, 1], wrong, [0]),
      "push.items": cat([6, 1, 0], wrong),
      "push.items.update": cat([6, 1, 0, 1], string("page"), wrong),
      "push.models.model": cat([6, 1, 4, 0, 1], string("page"), wrong),
      "push.records.op": cat([6, 1, 2, 0, 1], string("threads:page"), wrong),
      "snapshot.covers": cat([3], string("page"), wrong, [1, 0]),
      "snapshot.state": cat([3], string("page"), [1], wrong),
      "presence.state": cat([4], string("page"), wrong),
    };
    for (const [field, bytes] of Object.entries(fields)) {
      expect(() => (decodeClient(bytes), field)).toThrow();
    }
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
    expect(() => decodeClient(cat([6, 1, 0], uint(1_000_000), [0, 0]))).toThrow("too many");
    expect(() => decodeRelay(cat([13], uint(2 ** 40)))).toThrow("too many");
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
