import { LydieError } from "@lydie/contract";
import type { Document, Rekeyed } from "@lydie/contract";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

import type { DbRead, SlotAnchor, SlotKeys } from "./ports.ts";
import type { MutationContext } from "./runtime.ts";

export type Placement = {
  afterId?: string | undefined;
  beforeId?: string | undefined;
  sortKey?: string | undefined;
  siblings?: Rekeyed | undefined;
};
type Sibling = { id: string; sortKey: string };

// `back`: the key that puts what moved where it was, for undo.
export type Place = { sortKey: string; siblings: Rekeyed; back: string | undefined };

// A slot between siblings that share a key (two devices made them, or an import did); null when the slot is
// not between two of them. Those after it get new keys, in the order they have. `siblings`: at least all
// with that key. `next`: the key after theirs. `fixed`: whose key is not this person's to change.
export function placeInTie(
  siblings: readonly Sibling[],
  { afterId, beforeId }: Placement,
  next: string | null,
  moving?: Sibling,
  fixed: (id: string) => boolean = () => false,
): Place | null {
  const anchor = siblings.find((s) => s.id === (afterId ?? beforeId));
  if (!anchor || anchor.id === moving?.id) return null;
  const { sortKey: key } = anchor;
  const tied = siblings
    .filter((s) => s.sortKey === key && s.id !== moving?.id)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const at = (id: string) => tied.findIndex((s) => s.id === id);
  let slot = afterId ? at(afterId) + 1 : at(beforeId!);
  if (afterId && beforeId && at(beforeId) < slot) return null;
  // Those before one that keeps its key cannot pass it.
  slot = Math.max(slot, ...tied.map((s, i) => (fixed(s.id) ? i + 1 : 0)));
  if (slot === 0 || slot === tied.length) return null;

  const was = moving?.sortKey === key ? tied.filter((s) => s.id < moving.id).length : -1;
  if (was === slot) return { sortKey: key, siblings: [], back: key };
  const after: (Sibling | null)[] = tied.slice(slot);
  if (was > slot) after.splice(was - slot, 0, null);
  // Undo puts it back among them, so they stay on their side of where it was.
  const old = moving && moving.sortKey > key ? moving.sortKey : null;
  const upper = old && (!next || old < next) ? old : next;
  const [sortKey, ...keys] = generateNKeysBetween(key, upper, after.length + 1);
  return {
    sortKey: sortKey!,
    siblings: after.flatMap((s, i) => (s ? [{ id: s.id, from: key, sortKey: keys[i]! }] : [])),
    back: was > slot ? keys[was - slot] : moving?.sortKey,
  };
}

// Those of a recorded list that still are where it found them.
export const stillTied = (siblings: readonly Sibling[], recorded: Rekeyed = []): Rekeyed =>
  recorded.filter(({ id, from }) => siblings.some((s) => s.id === id && s.sortKey === from));

// The slot of a page among the live children of `parentId`, with room made for it.
export async function placePage(
  ctx: MutationContext,
  workspaceId: string,
  parentId: string | null,
  placement: Placement,
  moving?: Document,
): Promise<{ sortKey: string; back: string | undefined }> {
  const { docs } = ctx.tx;
  const place = async (): Promise<Place> => {
    const { sortKey, afterId, beforeId } = placement;
    if (sortKey) {
      const named = placement.siblings
        ? await docs.getMany(placement.siblings.map((s) => s.id))
        : [];
      const live = named.filter(
        (d) => d.workspaceId === workspaceId && d.parentId === parentId && !d.deletedAt,
      );
      const siblings = stillTied(live, placement.siblings);
      const editable = await docs.editable?.(siblings.map((s) => s.id));
      return {
        sortKey,
        siblings: siblings.filter((s) => editable?.has(s.id) ?? true),
        back: moving?.sortKey,
      };
    }
    const anchorId = afterId ?? beforeId;
    const anchor = anchorId ? await docs.get(anchorId) : null;
    if (anchor?.parentId === parentId && !anchor.deletedAt) {
      const tied = await (docs.withSortKey ?? withSortKey(ctx.tx))(
        workspaceId,
        parentId,
        anchor.sortKey,
      );
      const others = tied.filter((d) => d.id !== moving?.id);
      if (others.length > 1) {
        const last = { afterId: others.at(-1)!.id };
        const next = (await keysAround(ctx.tx, workspaceId, parentId, last, moving?.id))?.upper;
        const editable = await docs.editable?.(tied.map((d) => d.id));
        const old =
          moving?.parentId === parentId ? moving : moving && { id: moving.id, sortKey: "" };
        const found = placeInTie(
          tied,
          placement,
          next ?? null,
          old,
          (id) => !(editable?.has(id) ?? true),
        );
        if (found) return { ...found, back: old === moving ? found.back : moving?.sortKey };
      }
    }
    const key = await placeKey(ctx.tx, workspaceId, parentId, placement, moving?.id);
    return { sortKey: key, siblings: [], back: moving?.sortKey };
  };
  const { sortKey, siblings, back } = await place();
  await rekey(ctx, siblings, (id, patch) => docs.update(id, patch));
  return { sortKey, back };
}

// Nobody moved these: they stay as they were for whoever changed them last, and for an undo of that.
export async function rekey(
  ctx: MutationContext,
  siblings: Rekeyed,
  write: (id: string, patch: { sortKey: string }) => Promise<void>,
): Promise<void> {
  if (siblings.length === 0) return;
  await ctx.tidy(async () => {
    for (const { id, sortKey } of siblings) await write(id, { sortKey });
  });
  ctx.pin({ siblings });
}

const withSortKey =
  (tx: DbRead) => async (workspaceId: string, parentId: string | null, sortKey: string) =>
    (await tx.docs.children(workspaceId, parentId)).filter((d) => d.sortKey === sortKey);

// Picks a fractional key for a document placed among the live children of `parentId`.
// `excludeId` is the document being moved, which must not count as its own sibling.
export async function placeKey(
  tx: DbRead,
  workspaceId: string,
  parentId: string | null,
  placement: Placement,
  excludeId?: string,
): Promise<string> {
  if (placement.sortKey) return placement.sortKey;
  const slot = (anchor: SlotAnchor, field: string, id: string) =>
    keysAround(tx, workspaceId, parentId, anchor, excludeId).then((keys) => {
      if (!keys) {
        throw new LydieError(
          "invalid_input",
          `${field} ${id} is not a sibling under the target parent`,
        );
      }
      return keys;
    });

  let lower: string | null;
  let upper: string | null;
  if (placement.afterId && placement.beforeId) {
    lower = (await slot({ afterId: placement.afterId }, "afterId", placement.afterId)).lower;
    upper = (await slot({ beforeId: placement.beforeId }, "beforeId", placement.beforeId)).upper;
    if (lower === null || upper === null || lower >= upper) {
      throw new LydieError("invalid_input", "afterId must come before beforeId");
    }
  } else if (placement.afterId) {
    ({ lower, upper } = await slot({ afterId: placement.afterId }, "afterId", placement.afterId));
  } else if (placement.beforeId) {
    ({ lower, upper } = await slot(
      { beforeId: placement.beforeId },
      "beforeId",
      placement.beforeId,
    ));
  } else {
    ({ lower, upper } = (await keysAround(tx, workspaceId, parentId, { end: true }, excludeId))!);
  }
  return generateKeyBetween(lower, upper);
}

// For `{ afterId }`: lower is the anchor's key, upper the next distinct key. For `{ beforeId }`:
// upper is the anchor's key, lower the previous distinct key. For `{ end }`: lower is the last key.
// Concurrent inserts can leave equal keys, hence "distinct".
async function keysAround(
  tx: DbRead,
  workspaceId: string,
  parentId: string | null,
  anchor: SlotAnchor,
  excludeId: string | undefined,
): Promise<SlotKeys | null> {
  if (tx.docs.slotKeys) return tx.docs.slotKeys(workspaceId, parentId, anchor, excludeId);
  const siblings = (await tx.docs.children(workspaceId, parentId)).filter(
    (d) => d.id !== excludeId,
  );
  const keys = siblings.map((d) => d.sortKey);
  if ("end" in anchor) return { lower: keys.at(-1) ?? null, upper: null };
  const id = "afterId" in anchor ? anchor.afterId : anchor.beforeId;
  const index = siblings.findIndex((d) => d.id === id);
  if (index === -1) return null;
  const key = keys[index]!;
  if ("afterId" in anchor) return { lower: key, upper: keys.find((k) => k > key) ?? null };
  const lower = keys.filter((k) => k < key);
  return { lower: lower[lower.length - 1] ?? null, upper: key };
}
