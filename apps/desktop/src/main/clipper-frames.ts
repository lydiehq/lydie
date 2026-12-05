// Native messaging's framing, which the relay passes through unchanged: a 32-bit length in the
// machine's byte order, then that many bytes of UTF-8 JSON. Electron-free.
import { endianness } from "node:os";

// What the app reads in one message. A capture is at most 200,000 characters of Markdown, a few
// times that once escaped as JSON and encoded; browsers allow 64 MiB to a host.
export const MAX_INBOUND_FRAME = 8 * 1024 * 1024;
// Browsers take at most 1 MB from a host.
export const MAX_OUTBOUND_FRAME = 1024 * 1024;

const littleEndian = endianness() === "LE";

export class FrameTooLarge extends Error {
  constructor(readonly size: number) {
    super(`A message of ${size} bytes is more than this side reads`);
  }
}

export function encodeFrame(value: unknown, max = MAX_OUTBOUND_FRAME): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.length > max) throw new FrameTooLarge(body.length);
  const head = Buffer.alloc(4);
  if (littleEndian) head.writeUInt32LE(body.length);
  else head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

// Collects chunks as they arrive (a frame can be split anywhere, and one chunk can hold several)
// and hands over each frame's text.
export class FrameReader {
  private buffered: Buffer[] = [];
  private size = 0;

  constructor(
    private readonly onFrame: (text: string) => void,
    private readonly max = MAX_INBOUND_FRAME,
  ) {}

  // Throws FrameTooLarge as soon as a length says so, before its bytes arrive.
  push(chunk: Buffer): void {
    this.buffered.push(chunk);
    this.size += chunk.length;
    while (this.size >= 4) {
      if (this.buffered[0]!.length < 4) this.buffered = [Buffer.concat(this.buffered)];
      const first = this.buffered[0]!;
      const length = littleEndian ? first.readUInt32LE(0) : first.readUInt32BE(0);
      if (length > this.max) throw new FrameTooLarge(length);
      // Joined once the whole frame is here, not on every chunk of a large one.
      if (this.size < 4 + length) return;
      const all = this.buffered.length === 1 ? first : Buffer.concat(this.buffered);
      const text = all.toString("utf8", 4, 4 + length);
      const rest = all.subarray(4 + length);
      this.buffered = rest.length ? [rest] : [];
      this.size = rest.length;
      this.onFrame(text);
    }
  }
}
