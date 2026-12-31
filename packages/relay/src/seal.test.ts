import { expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";

import { noise } from "../test/devices.ts";
import { MAX_COMMENT_BYTES, squeeze, unsqueeze } from "./seal.ts";

const bomb = (megabytes: number) =>
  new Uint8Array([3, ...deflateRawSync(new Uint8Array(megabytes * 1024 * 1024))]);

test("bytes that would inflate beyond the limit are given up on, a small one for a comment", () => {
  expect(() => unsqueeze(bomb(100))).toThrow("larger than");
  expect(unsqueeze(bomb(20)).update.byteLength).toBe(20 * 1024 * 1024);
  expect(() => unsqueeze(bomb(1), MAX_COMMENT_BYTES)).toThrow("larger than");
  const plain = new Uint8Array(MAX_COMMENT_BYTES + 1);
  expect(() => unsqueeze(squeeze(plain), MAX_COMMENT_BYTES)).toThrow("larger than");
});

// Around the size of the buffer that small ones are inflated into, and where the input is long.
test.each([97, 262_143, 262_144, 262_145, 900_000])("%d bytes come back as they were", (size) => {
  const bytes = new TextEncoder().encode(noise(size)).slice(0, size);
  bytes.fill(7, 0, size >> 1);
  const [one, two] = [squeeze(bytes), squeeze(bytes.toReversed())];
  const first = unsqueeze(one).update;
  expect(Buffer.from(unsqueeze(two).update).equals(bytes.toReversed())).toBe(true);
  expect(Buffer.from(first).equals(bytes)).toBe(true);
});

// Bytes that devices and relays have stored must stay readable: a change to the dictionary or to the
// tags that breaks this needs tags of its own.
test("what was squeezed before still opens", () => {
  const text = "A paragraph with bold and a link, a heading, a bulletList and a listItem in it. ";
  const stored = "A3NEagaCYwfcZkSEIigSoEEBYiK1I2FqoK1JYBYEFl8K1DYPAA==";
  const { update } = unsqueeze(Uint8Array.from(Buffer.from(stored, "base64")));
  expect(new TextDecoder().decode(update)).toBe(text.repeat(2));
});
