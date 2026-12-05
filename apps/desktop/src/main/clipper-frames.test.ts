import { describe, expect, test } from "bun:test";

import { encodeFrame, FrameReader, FrameTooLarge } from "./clipper-frames.ts";

function collect(max?: number) {
  const frames: unknown[] = [];
  const reader = new FrameReader((text) => frames.push(JSON.parse(text)), max);
  return { frames, reader };
}

describe("native messaging frames", () => {
  test("a length in the machine's byte order, then UTF-8 JSON", () => {
    const frame = encodeFrame({ text: "café" });
    expect(frame.readUInt32LE(0)).toBe(Buffer.byteLength('{"text":"café"}'));
    expect(frame.subarray(4).toString("utf8")).toBe('{"text":"café"}');
  });

  test("a frame split anywhere, even inside its length", () => {
    const { frames, reader } = collect();
    const bytes = encodeFrame({ a: 1, text: "ü".repeat(50) });
    for (let i = 0; i < bytes.length; i += 3) reader.push(bytes.subarray(i, i + 3));
    expect(frames).toEqual([{ a: 1, text: "ü".repeat(50) }]);
  });

  test("several frames in one chunk, and one that ends in the next", () => {
    const { frames, reader } = collect();
    const all = Buffer.concat([
      encodeFrame({ n: 1 }),
      encodeFrame({ n: 2 }),
      encodeFrame({ n: 3 }),
    ]);
    reader.push(all.subarray(0, all.length - 2));
    expect(frames).toEqual([{ n: 1 }, { n: 2 }]);
    reader.push(all.subarray(all.length - 2));
    expect(frames).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  test("a length over the limit fails before its bytes arrive", () => {
    const { reader } = collect(1000);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(5000);
    expect(() => reader.push(head)).toThrow(FrameTooLarge);
  });

  test("a capture's largest Markdown fits what the app reads", () => {
    const { frames, reader } = collect();
    const markdown = `"${"ü\n".repeat(100_000)}`;
    reader.push(encodeFrame({ markdown }, Number.MAX_SAFE_INTEGER));
    expect(frames).toEqual([{ markdown }]);
  });

  test("nothing over the 1 MB a browser takes from a host is sent", () => {
    expect(() => encodeFrame({ text: "x".repeat(1024 * 1024) })).toThrow(FrameTooLarge);
  });
});
