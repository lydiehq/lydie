import { inflateSync } from "fflate";

// What deflate is given up front: the names of every block and mark, and a made-up page that has one of
// each, as its file and as the editor's document. Most of a small page is what these repeat. The bytes
// are part of the wire format and of what devices and relays have stored: a better dictionary needs
// tags of its own (`seal.ts`).
const PACKED =
  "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";

export const DICTIONARY: Uint8Array = inflateSync(
  Uint8Array.from(atob(PACKED), (char) => char.charCodeAt(0)),
);
