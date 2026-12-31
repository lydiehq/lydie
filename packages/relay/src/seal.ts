import { deflateSync, Inflate, inflateSync } from "fflate";

// What a device does to an update before it leaves and after it arrives. The relay is never
// given one.
export type Seal = {
  seal(doc: string, plain: Uint8Array): Uint8Array;
  open(doc: string, sealed: Uint8Array): Uint8Array;
};

const RAW = 0;
const DEFLATED = 1;
const SNAPSHOT = 2;

// What a device holds of one update, comment or cursor once it is inflated. Deflate makes a thousand
// bytes of one, so without a limit anyone who may write can run the others out of memory.
export const MAX_UPDATE_BYTES = 64 * 1024 * 1024;
export const MAX_COMMENT_BYTES = 64 * 1024;
export const MAX_CURSOR_BYTES = 8 * 1024;

// The names the editor's document spells out in every update, given to deflate up front so a
// small page does not pay for them again.
const DICTIONARY = new TextEncoder().encode(
  "colwidth rowspan colspan align tableHeader tableCell tableRow table codeBlock language " +
    "taskItem checked taskList orderedList horizontalRule hardBreak image callout heading level " +
    "blockquote rawBlock rawInline source wikilink target strike italic link href bold code " +
    "bulletList listItem paragraph properties sources meta title default",
);

const deflate = (bytes: Uint8Array) => deflateSync(bytes, { dictionary: DICTIONARY });

// Reused, since fflate would make its output anew for every page, and larger each time it fills.
let scratch: Uint8Array | null = null;
const SCRATCH_BYTES = 256 * 1024;
const CHUNK_BYTES = 16 * 1024;

function inflate(bytes: Uint8Array, limit: number): Uint8Array {
  const tooLarge = () => new Error(`larger than ${limit} bytes`);
  if (bytes.byteLength <= SCRATCH_BYTES / 4) {
    scratch ??= new Uint8Array(SCRATCH_BYTES);
    const out = inflateSync(bytes, { dictionary: DICTIONARY, out: scratch });
    if (out.byteLength > limit) throw tooLarge();
    // What does not fit is cut off without a word.
    if (out.byteLength < SCRATCH_BYTES) return out.slice();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const stream = new Inflate({ dictionary: DICTIONARY }, (chunk) => {
    chunks.push(chunk);
    size += chunk.byteLength;
  });
  for (let at = 0; at < bytes.byteLength; at += CHUNK_BYTES) {
    const end = at + CHUNK_BYTES;
    stream.push(bytes.subarray(at, end), end >= bytes.byteLength);
    if (size > limit) throw tooLarge();
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

function tagged(tag: number, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.byteLength + 1);
  out[0] = tag;
  out.set(body, 1);
  return out;
}

// The editor's Yjs document names every block and mark in full, about three times the Markdown
// it stands for. Deflating an update on the device, before it is sealed, takes most of that back;
// a keystroke is too small to gain and goes as it is.
export function squeeze(update: Uint8Array): Uint8Array {
  if (update.byteLength > 96) {
    const deflated = deflate(update);
    if (deflated.byteLength < update.byteLength) return tagged(DEFLATED, deflated);
  }
  return tagged(RAW, update);
}

// A snapshot with a note beside it (for a page: its file's text, so a device that only needs the
// file does not have to build the document). Deflated together, since they repeat each other.
export function squeezeSnapshot(state: Uint8Array, note: Uint8Array): Uint8Array {
  const joined = new Uint8Array(4 + state.byteLength + note.byteLength);
  new DataView(joined.buffer).setUint32(0, state.byteLength);
  joined.set(state, 4);
  joined.set(note, 4 + state.byteLength);
  return tagged(SNAPSHOT, deflate(joined));
}

// An update as `unsqueeze` takes it, without making it smaller.
export const wrap = (update: Uint8Array): Uint8Array => tagged(RAW, update);

export const hasNote = (bytes: Uint8Array): boolean => bytes[0] === SNAPSHOT;

// Throws on what is not one of the above, or would be larger than `limit`.
export function unsqueeze(
  bytes: Uint8Array,
  limit = MAX_UPDATE_BYTES,
): { update: Uint8Array; note: Uint8Array | null } {
  const [tag] = bytes;
  const body = bytes.subarray(1);
  if (tag === RAW) {
    if (body.byteLength > limit) throw new Error(`larger than ${limit} bytes`);
    return { update: body, note: null };
  }
  if (tag !== DEFLATED && tag !== SNAPSHOT) throw new Error(`unknown tag ${tag}`);
  const plain = inflate(body, limit);
  if (tag === DEFLATED) return { update: plain, note: null };
  const length = new DataView(plain.buffer, plain.byteOffset).getUint32(0);
  if (length + 4 > plain.byteLength) throw new Error("truncated snapshot");
  return { update: plain.subarray(4, 4 + length), note: plain.subarray(4 + length) };
}
