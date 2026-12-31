import * as Y from "yjs";

import { hasNote, unsqueeze, wrap } from "./seal.ts";

// `Y.mergeUpdates` takes time that grows with the square of how many it is given.
const GROUP = 16;

export function mergeUpdates(updates: readonly Uint8Array[]): Uint8Array {
  if (!updates.length) throw new Error("nothing to merge");
  let left = updates;
  while (left.length > 1) {
    const merged: Uint8Array[] = [];
    for (let i = 0; i < left.length; i += GROUP) {
      const group = left.slice(i, i + GROUP);
      merged.push(group.length === 1 ? group[0]! : Y.mergeUpdates(group));
    }
    left = merged;
  }
  return left[0]!;
}

function updateOf(part: Uint8Array): Uint8Array | null {
  try {
    const { update } = unsqueeze(part);
    Y.decodeUpdate(update);
    return update;
  } catch {
    return null;
  }
}

// A document's parts are the updates it consists of, each as `squeeze` or `wrap` made it. `update` is
// all that can be read of them, in one, and `isWhole` whether that is everything.
export type Read = { update: Uint8Array | null; isWhole: boolean };

export function readParts(parts: readonly Uint8Array[]): Read {
  const updates = parts.flatMap((part) => updateOf(part) ?? []);
  const update = updates.length ? mergeUpdates(updates) : null;
  return { update, isWhole: updates.length === parts.length };
}

const joined = (parts: readonly Uint8Array[]) =>
  mergeUpdates(parts.map((part) => unsqueeze(part).update));

// The same document in one part. Null when some of it cannot be read: merged, nobody could tell.
export function joinParts(parts: readonly Uint8Array[]): Uint8Array | null {
  if (parts.length === 1) return parts[0]!;
  try {
    return parts.length ? wrap(joined(parts)) : null;
  } catch {
    return null;
  }
}

// What came beside a snapshot. It describes the document only while nothing follows the snapshot.
export function noteOf(parts: readonly Uint8Array[]): Uint8Array | null {
  const [part] = parts;
  if (!part || parts.length > 1 || !hasNote(part)) return null;
  try {
    return unsqueeze(part).note;
  } catch {
    return null;
  }
}

// A new document of all that can be read of the parts.
export function build(
  parts: readonly Uint8Array[],
  origin?: unknown,
): { ydoc: Y.Doc; isWhole: boolean } {
  if (!parts.length) return { ydoc: new Y.Doc(), isWhole: true };
  try {
    const whole = docOf(joined(parts), origin);
    if (whole) return { ydoc: whole, isWhole: true };
  } catch {
    // Some of it cannot be read. What follows finds out which, by decoding everything twice.
  }
  const { update } = readParts(parts);
  const rest = update && docOf(update, origin);
  if (rest || !update) return { ydoc: rest ?? new Y.Doc(), isWhole: false };
  // One decodes and cannot be applied: it is found by leaving each out in turn.
  let sound: Uint8Array | null = null;
  for (const part of parts) {
    const next = updateOf(part);
    if (!next) continue;
    const together: Uint8Array = sound ? mergeUpdates([sound, next]) : next;
    const tried = docOf(together);
    if (tried) sound = together;
    tried?.destroy();
  }
  return { ydoc: (sound && docOf(sound, origin)) ?? new Y.Doc(), isWhole: false };
}

function docOf(update: Uint8Array, origin?: unknown): Y.Doc | null {
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, update, origin);
    return ydoc;
  } catch {
    ydoc.destroy();
    return null;
  }
}
