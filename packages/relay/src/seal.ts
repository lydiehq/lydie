import { deflateSync, inflateSync } from "fflate";

// What a device does to an update before it leaves and after it arrives. The relay is never
// given one.
export type Seal = {
  seal(doc: string, plain: Uint8Array): Uint8Array;
  open(doc: string, sealed: Uint8Array): Uint8Array;
};

const RAW = 0;
const DEFLATED = 1;
const SNAPSHOT = 2;

// The names the editor's document spells out in every update, given to deflate up front so a
// small page does not pay for them again.
const DICTIONARY = new TextEncoder().encode(
  "colwidth rowspan colspan align tableHeader tableCell tableRow table codeBlock language " +
    "taskItem checked taskList orderedList horizontalRule hardBreak image callout heading level " +
    "blockquote rawBlock rawInline source wikilink target strike italic link href bold code " +
    "bulletList listItem paragraph properties sources meta title default",
);

const deflate = (bytes: Uint8Array) => deflateSync(bytes, { dictionary: DICTIONARY });
const inflate = (bytes: Uint8Array) => inflateSync(bytes, { dictionary: DICTIONARY });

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

export function unsqueeze(bytes: Uint8Array): { update: Uint8Array; note: Uint8Array | null } {
  const body = bytes.subarray(1);
  if (bytes[0] === RAW) return { update: body, note: null };
  const plain = inflate(body);
  if (bytes[0] === DEFLATED) return { update: plain, note: null };
  const length = new DataView(plain.buffer, plain.byteOffset).getUint32(0);
  return { update: plain.subarray(4, 4 + length), note: plain.subarray(4 + length) };
}
