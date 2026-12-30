import { isUuid, ownValue } from "@lydie/contract";
import type { Document } from "@lydie/contract";

import { resolveLinks, targetKey } from "./links.ts";
import type { LinkRow } from "./ports.ts";
import type { MutationContext } from "./runtime.ts";
import { linkKey } from "./text.ts";

const idsIn = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter((item) => isUuid(item));

async function linksOf(
  ctx: MutationContext,
  sourceIds: readonly string[],
): Promise<Map<string, LinkRow[]>> {
  const { links } = ctx.tx;
  const rows = links.fromMany
    ? await links.fromMany(sourceIds)
    : (await Promise.all(sourceIds.map(async (id) => (await links.from?.(id)) ?? []))).flat();
  const by = new Map<string, LinkRow[]>(sourceIds.map((id) => [id, []]));
  for (const row of rows) by.get(row.sourceId)?.push(row);
  return by;
}

async function replaceLinks(ctx: MutationContext, changed: ReadonlyMap<string, LinkRow[]>) {
  const { links } = ctx.tx;
  const entries = [...changed].map(([sourceId, rows]) => ({ sourceId, links: rows }));
  if (links.replaceFromMany) return links.replaceFromMany(entries);
  for (const entry of entries) await links.replaceFrom(entry.sourceId, entry.links);
}

// A relation's value is a link to each page it names, for as long as the property is a relation of
// the collection the row is in. `on`: keys that became relations; `off`: keys that no longer are.
export async function relinkRelations(
  ctx: MutationContext,
  rows: readonly Document[],
  { on, off }: { on: readonly string[]; off: readonly string[] },
): Promise<void> {
  if (!ctx.tx.links.from && !ctx.tx.links.fromMany) return;
  const holding = rows.filter((row) =>
    [...on, ...off].some((key) => idsIn(ownValue(row.properties, key)).length > 0),
  );
  if (holding.length === 0) return;
  const existing = await linksOf(
    ctx,
    holding.map((row) => row.id),
  );
  const named = holding.flatMap((row) => on.flatMap((key) => idsIn(ownValue(row.properties, key))));
  const pages = new Map(
    (named.length > 0 ? await ctx.tx.docs.getMany([...new Set(named)]) : []).map((d) => [d.id, d]),
  );
  const changed = new Map<string, LinkRow[]>();
  for (const row of holding) {
    const before = existing.get(row.id)!;
    const after = before.filter(
      (link) => !(off.includes(link.sourceProperty ?? "") && isUuid(link.targetRef)),
    );
    for (const key of on)
      for (const id of new Set(idsIn(ownValue(row.properties, key)))) {
        if (after.some((link) => link.sourceProperty === key && link.targetRef === id)) continue;
        after.push({
          id: ctx.ids.uuid(),
          workspaceId: row.workspaceId,
          sourceId: row.id,
          sourceBlockId: null,
          targetId: pages.get(id)?.workspaceId === row.workspaceId ? id : null,
          targetRef: id,
          targetKey: targetKey(id),
          targetHeading: null,
          targetBlockId: null,
          kind: "link",
          syntax: "wikilink",
          sourceProperty: key,
        });
      }
    if (after.length !== before.length || after.some((link, i) => link !== before[i]))
      changed.set(row.id, after);
  }
  if (changed.size > 0) await replaceLinks(ctx, changed);
}

// The links in a property's values go with the values to its new key.
export async function renameLinkProperty(
  ctx: MutationContext,
  sourceIds: readonly string[],
  from: string,
  to: string,
): Promise<void> {
  if (sourceIds.length === 0) return;
  const changed = new Map<string, LinkRow[]>();
  for (const [sourceId, rows] of await linksOf(ctx, sourceIds)) {
    if (!rows.some((row) => row.sourceProperty === from)) continue;
    changed.set(
      sourceId,
      rows.map((row) => (row.sourceProperty === from ? { ...row, sourceProperty: to } : row)),
    );
  }
  if (changed.size > 0) await replaceLinks(ctx, changed);
}

// The links of `sourceIds` that `which` picks look for their page again, as if they were just
// written. Returns the documents that had any.
async function resolveAgain(
  ctx: MutationContext,
  sourceIds: readonly string[],
  which: (link: LinkRow) => boolean,
): Promise<string[]> {
  if (sourceIds.length === 0) return [];
  const existing = await linksOf(ctx, [...new Set(sourceIds)]);
  const changed = new Map<string, LinkRow[]>();
  for (const source of await ctx.tx.docs.getMany([...existing.keys()])) {
    const rows = existing.get(source.id)!;
    const picked = rows.filter(which);
    if (picked.length === 0) continue;
    const found = await resolveLinks(
      ctx.tx,
      source,
      picked.map((link) => ({ target: link.targetRef, syntax: link.syntax })),
    );
    const targets = new Map(picked.map((link, i) => [link, found[i] ?? null]));
    changed.set(
      source.id,
      rows.map((row) => (targets.has(row) ? { ...row, targetId: targets.get(row)! } : row)),
    );
  }
  if (changed.size > 0) await replaceLinks(ctx, changed);
  return [...changed.keys()];
}

// Lets go of the links that lead to a document by a title it no longer has.
export const releaseLinks = (
  ctx: MutationContext,
  documentId: string,
  key: string,
  sourceIds: readonly string[],
): Promise<string[]> =>
  resolveAgain(ctx, sourceIds, (link) => link.targetId === documentId && link.targetKey === key);

// Links written while a page was in the trash wait for it: they get it once it is back.
export async function wakeLinks(ctx: MutationContext, restored: readonly Document[]) {
  const { links } = ctx.tx;
  if (!links.danglingFrom || restored.length === 0) return;
  const keys = new Set(restored.map((doc) => linkKey(doc.title)));
  const sources: string[] = [];
  for (const key of keys)
    sources.push(...(await links.danglingFrom(restored[0]!.workspaceId, key)));
  await resolveAgain(ctx, sources, (link) => link.targetId === null && keys.has(link.targetKey));
}

// The other way round: waiting links of `sourceIds` with this key get the document.
export async function catchLinks(
  ctx: MutationContext,
  documentId: string,
  key: string,
  sourceIds: readonly string[],
): Promise<void> {
  if (sourceIds.length === 0) return;
  const changed = new Map<string, LinkRow[]>();
  for (const [sourceId, rows] of await linksOf(ctx, [...new Set(sourceIds)])) {
    const waits = (link: LinkRow) => link.targetId === null && link.targetKey === key;
    if (rows.some(waits))
      changed.set(
        sourceId,
        rows.map((row) => (waits(row) ? { ...row, targetId: documentId } : row)),
      );
  }
  if (changed.size > 0) await replaceLinks(ctx, changed);
}
