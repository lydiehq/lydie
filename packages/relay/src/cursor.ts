import * as Y from "yjs";

import { Reader, Writer } from "./protocol.ts";

// Where someone is in a page: null when they left it, `cursor: null` when they only have it open. As
// y-tiptap keeps it in the awareness state, or as JSON of that.
export type Presence = { cursor: { anchor: unknown; head: unknown } | null } | null;

const GONE = 0;
const OPEN = 1;
const CARET = 2;
const SELECTION = 3;

const position = (place: unknown) =>
  Y.encodeRelativePosition(Y.createRelativePositionFromJSON(place));

// Who it is stands beside it, from the relay, which also says when their connection is over. So this has
// no name to forge, and nobody can move another's.
export function encodePresence(presence: Presence): Uint8Array {
  if (!presence) return new Uint8Array([GONE]);
  if (!presence.cursor) return new Uint8Array([OPEN]);
  const [anchor, head] = [position(presence.cursor.anchor), position(presence.cursor.head)];
  const isCaret = anchor.length === head.length && anchor.every((byte, i) => byte === head[i]);
  const w = new Writer().uint(isCaret ? CARET : SELECTION).bytes(head);
  return isCaret ? w.done() : w.bytes(anchor).done();
}

export function decodePresence(bytes: Uint8Array): Presence {
  const r = new Reader(bytes);
  const kind = r.uint();
  if (kind === GONE) return null;
  if (kind === OPEN) return { cursor: null };
  if (kind !== CARET && kind !== SELECTION) throw new Error(`unknown presence ${kind}`);
  const read = () => Y.relativePositionToJSON(Y.decodeRelativePosition(r.bytes())) as unknown;
  const head = read();
  return { cursor: { head, anchor: kind === CARET ? head : read() } };
}
