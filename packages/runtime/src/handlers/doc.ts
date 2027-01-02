import { isUuid, linkKey, LydieError, normalizeId, ownValue, targetKey } from "@lydie/contract";
import type {
  Attachment,
  Document,
  DocumentVersion,
  Operations,
  OutputOf,
  Properties,
  Warning,
} from "@lydie/contract";

import { isRelativeLink, resolveLinks } from "../links.ts";
import type { DbRead, DbTx, DocPatch, LinkRow, RestoredVersion } from "../ports.ts";
import { placeKey, placePage } from "../position.ts";
import {
  bodyLinkRows,
  cachedRelationKeys,
  propertyLinks,
  relationKeysIn,
} from "../property-links.ts";
import { catchLinks, releaseLinks, relinkRelations, wakeLinks } from "../relation-links.ts";
import type { Handlers, MutationContext, Prepares } from "../runtime.ts";
import { sharedEnds } from "../shared-ends.ts";
import { applyEdits, bodyVersion } from "../text.ts";
import type { Extracted, ExtractedLink } from "../text.ts";
import { nameRowOptions, syncRowRelations } from "./database.ts";
import { openThreads } from "./thread.ts";

export async function requireDoc(tx: DbRead, id: string): Promise<Document> {
  const doc = await tx.docs.get(id);
  if (!doc) throw new LydieError("not_found", `Document ${id} not found`);
  return doc;
}

export async function requireLive(tx: DbRead, id: string): Promise<Document> {
  const doc = await requireDoc(tx, id);
  if (doc.deletedAt) {
    throw new LydieError("not_found", `Document ${id} is in the trash`, {
      hint: "Restore it with doc.restore first.",
    });
  }
  return doc;
}

async function requireParent(tx: DbRead, workspaceId: string, parentId: string): Promise<void> {
  const parent = await requireLive(tx, parentId);
  if (parent.workspaceId !== workspaceId) {
    throw new LydieError("invalid_input", `Parent ${parentId} is in another workspace`);
  }
}

export function unsupported(what: string): never {
  throw new LydieError("internal", `${what} is not supported by this backend`);
}

// Stable key of a link as written, to carry its resolution over when the body is re-extracted.
const writtenAs = (l: {
  kind: string;
  syntax?: string | undefined;
  targetRef: string;
  sourceProperty?: string | null | undefined;
}) => `${l.kind}\u0000${l.syntax ?? ""}\u0000${l.targetRef}\u0000${l.sourceProperty ?? ""}`;

// A cursor is how many came before it ("o20").
function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const offset = /^o(\d{1,6})$/.exec(cursor)?.[1];
  if (!offset) throw new LydieError("invalid_input", "This is not a cursor of an earlier page");
  return Number(offset);
}

function pageOf<T>(all: readonly T[], from: number, limit: number | undefined) {
  const to = limit === undefined ? all.length : from + limit;
  return { items: all.slice(from, to), ...(to < all.length ? { nextCursor: `o${to}` } : {}) };
}

type LinkTargets = Record<string, string>;

// For an inverse that puts text back.
export const withTargets = (unlinked: LinkTargets): { linkTargets?: LinkTargets } =>
  Object.keys(unlinked).length > 0 ? { linkTargets: unlinked } : {};

// Rebuilds a document's link rows: its body links (`body`, freshly extracted; null keeps the
// stored ones) and the links in its properties ([[links]], relation values). `fresh`: the
// document was created in this transaction and has no link rows yet. `targets`: where links lead
// that have no row yet. Returns where the links led that are no longer written, by what they said:
// text put back (undo) cannot tell once a page has another title.
export async function indexLinks(
  ctx: MutationContext,
  doc: Document,
  body: readonly ExtractedLink[] | null,
  { fresh = false, targets }: { fresh?: boolean; targets?: LinkTargets | undefined } = {},
): Promise<LinkTargets> {
  if (body === null && !ctx.tx.links.from) return {};
  const existing = fresh ? [] : ((await ctx.tx.links.from?.(doc.id)) ?? []);
  // A link keeps pointing at the document it resolved to before (by id) while that document is
  // live, even if its title no longer matches: renames never silently break links. The file bridge
  // rewrites the link text on rename, as Obsidian does. So a link written as before, whose target
  // is still live, keeps it without being resolved again (a typing save resolves nothing). One
  // whose target is in the trash keeps that too unless another document has the title: the page
  // may come back.
  const previous = new Map<string, string>();
  for (const link of existing) if (link.targetId) previous.set(writtenAs(link), link.targetId);
  const live = new Set<string>();
  const trashed = new Set<string>();
  const ids = [...new Set([...previous.values(), ...Object.values(targets ?? {})])];
  if (ids.length > 0) {
    for (const d of await ctx.tx.docs.getMany(ids))
      if (d.workspaceId === doc.workspaceId) (d.deletedAt ? trashed : live).add(d.id);
  }
  type Wanted = {
    link: ExtractedLink;
    property: string | null;
    kept: string | undefined;
    gone: string | undefined;
  };
  const wanted: Wanted[] = [];
  const written = new Set<string>();
  const want = (link: ExtractedLink, property: string | null) => {
    const as = writtenAs({
      kind: link.kind,
      syntax: link.syntax,
      targetRef: link.target,
      sourceProperty: property,
    });
    written.add(as);
    const before = previous.get(as) ?? ownValue(targets, link.target) ?? "";
    wanted.push({
      link,
      property,
      kept: live.has(before) ? before : undefined,
      gone: trashed.has(before) ? before : undefined,
    });
  };
  for (const link of body ?? []) want(link, null);
  for (const link of propertyLinks(doc.properties, await cachedRelationKeys(ctx.tx, doc))) {
    want(link, link.property);
  }
  // Relative links follow the source's folder, which may have changed: those always resolve.
  const unresolved = wanted.filter((w) => !w.kept || isRelativeLink(w.link));
  const resolved = await resolveLinks(
    ctx.tx,
    doc,
    unresolved.map((w) => w.link),
  );
  const found = new Map(unresolved.map((w, i) => [w, resolved[i] ?? w.kept ?? w.gone ?? null]));
  // A link by id (a relation) names its page while that is in the trash as well.
  const byId = unresolved.flatMap((w) => {
    const id = found.get(w) ? null : normalizeId(w.link.target);
    return id ? [{ w, id }] : [];
  });
  if (byId.length > 0) {
    const pages = await ctx.tx.docs.getMany([...new Set(byId.map(({ id }) => id))]);
    const here = new Set(pages.flatMap((d) => (d.workspaceId === doc.workspaceId ? [d.id] : [])));
    for (const { w, id } of byId) if (here.has(id)) found.set(w, id);
  }
  const rows: LinkRow[] = body === null ? bodyLinkRows(existing) : [];
  for (const w of wanted) {
    const { link, property } = w;
    rows.push({
      id: ctx.ids.uuid(),
      workspaceId: doc.workspaceId,
      sourceId: doc.id,
      sourceBlockId: link.sourceBlockId,
      targetId: found.get(w) ?? w.kept ?? null,
      targetRef: link.target,
      targetKey: targetKey(link.target),
      targetHeading: link.heading,
      targetBlockId: link.blockId,
      kind: link.kind,
      syntax: link.syntax,
      sourceProperty: property,
    });
  }
  if (fresh) {
    if (rows.length > 0) await ctx.tx.links.replaceFrom(doc.id, rows, { fresh });
    return {};
  }
  const unlinked: LinkTargets = {};
  for (const link of body === null ? existing.filter((l) => l.sourceProperty) : existing)
    if (link.targetId && !normalizeId(link.targetRef) && !written.has(writtenAs(link)))
      unlinked[link.targetRef] = link.targetId;
  // Most body saves (typing) leave the links as they were: writing them again would only wake
  // every live query that reads links (backlinks, outgoing links).
  if (!ctx.tx.links.from || !sameLinks(existing, rows))
    await ctx.tx.links.replaceFrom(doc.id, rows);
  return unlinked;
}

function linkTuple(l: LinkRow): string {
  return JSON.stringify([
    l.workspaceId,
    l.targetId ?? null,
    l.targetRef,
    l.targetKey,
    l.targetHeading,
    l.targetBlockId,
    l.sourceBlockId,
    l.kind,
    l.syntax,
    l.sourceProperty ?? null,
  ]);
}

// The same links (ids aside), as multisets.
export function sameLinks(a: readonly LinkRow[], b: readonly LinkRow[]): boolean {
  if (a.length !== b.length) return false;
  const left = a.map(linkTuple).sort();
  const right = b.map(linkTuple).sort();
  return left.every((x, i) => x === right[i]);
}

// Whether properties can hold links at all (cheap check before touching the database).
function mayLink(properties: Properties): boolean {
  return Object.values(properties).some((v) =>
    (Array.isArray(v) ? v : [v]).some(
      (item) => typeof item === "string" && (item.includes("[[") || isUuid(item)),
    ),
  );
}

// After a document's properties changed: rebuilds its links if its property links differ.
export async function relinkProperties(
  ctx: MutationContext,
  doc: Document,
  before: Properties,
  targets?: LinkTargets,
): Promise<LinkTargets> {
  // Only the properties that changed matter: setting a status on a row that also holds relations
  // must not cost any reads.
  const changed = new Set(
    [...Object.keys(before), ...Object.keys(doc.properties)].filter(
      (k) => JSON.stringify(ownValue(before, k)) !== JSON.stringify(ownValue(doc.properties, k)),
    ),
  );
  const pick = (p: Properties) =>
    Object.fromEntries(Object.entries(p).filter(([k]) => changed.has(k)));
  if (!mayLink(pick(doc.properties)) && !mayLink(pick(before))) return {};
  const keys = await cachedRelationKeys(ctx.tx, doc);
  const now = propertyLinks(doc.properties, keys);
  if (JSON.stringify(now) === JSON.stringify(propertyLinks(before, keys))) return {};
  return indexLinks(ctx, doc, null, { targets });
}

// Which of a page's values are relations depends on the collection it is in.
async function relinkMoved(ctx: MutationContext, doc: Document, parentId: string | null) {
  if (parentId === doc.parentId || !mayLink(doc.properties)) return;
  const was = await relationKeysIn(ctx.tx, doc.parentId);
  const is = await relationKeysIn(ctx.tx, parentId);
  await relinkRelations(ctx, [doc], { on: [...is], off: [...was].filter((k) => !is.has(k)) });
}

// A body save marks the document edited (updatedAt, updatedBy) at most once a minute per author:
// stamping every save of a burst of typing would rewrite the document row each time, waking every
// live query that reads documents. Another author's save stamps at once.
const BODY_STAMP_MS = 60_000;

function bodyStamp(
  ctx: MutationContext,
  doc: Document,
): { updatedAt: string; updatedBy: string } | null {
  const age = Date.parse(ctx.now) - Date.parse(doc.updatedAt);
  if (doc.updatedBy === ctx.actorRef && age >= 0 && age < BODY_STAMP_MS) return null;
  return { updatedAt: ctx.now, updatedBy: ctx.actorRef };
}

// `previous` is the body being replaced (null: the document had none), for version history.
// `fresh`: the document was created in this transaction (nothing derived from a body exists yet).
async function writeBody(
  ctx: MutationContext,
  doc: Document,
  markdown: string,
  previous: string | null,
  {
    restoredFrom,
    fresh = false,
    targets,
  }: { restoredFrom?: string; fresh?: boolean; targets?: LinkTargets | undefined } = {},
): Promise<{ version: string; unlinked: LinkTargets }> {
  const version = bodyVersion(markdown);
  const options = fresh ? { fresh } : undefined;
  const extracted = ctx.extract(markdown);
  const body = { markdown, version };
  await ctx.tx.bodies.put(doc.id, doc.workspaceId, body, ctx.now, {
    ...options,
    words: extracted.words ?? extracted.text,
  });
  const unlinked = await indexBody(ctx, doc, extracted, { ...options, targets });
  ctx.emit("doc.bodyUpdated", doc.workspaceId, { id: doc.id, version }, { title: doc.title });
  const versions = ctx.versions;
  if (versions?.record) {
    const change = {
      documentId: doc.id,
      workspaceId: doc.workspaceId,
      before: previous,
      after: markdown,
      actor: ctx.actorRef,
      at: ctx.now,
      ...(restoredFrom ? { restoredFrom } : {}),
    };
    ctx.afterCommit(() => versions.record!(change));
  }
  return { version, unlinked };
}

// What a body save derives from the text: its links and its `^id` blocks.
async function indexBody(
  ctx: MutationContext,
  doc: Document,
  extracted: Extracted,
  { targets, ...fresh }: { fresh?: boolean; targets?: LinkTargets | undefined },
): Promise<LinkTargets> {
  const unlinked = await indexLinks(ctx, doc, extracted.links, { ...fresh, targets });
  if (fresh.fresh && extracted.blocks.length === 0) return unlinked;
  await ctx.tx.blocks?.replaceFor(
    doc.id,
    doc.workspaceId,
    extracted.blocks.map((b) => ({
      docId: doc.id,
      blockId: b.id,
      type: b.type,
      text: b.text,
      order: b.order,
    })),
    fresh,
  );
  return unlinked;
}

// Every document in a deleted document's subtree (they are all deleted: nothing live can sit under
// a deleted parent), with the root first.
async function subtreeIds(tx: DbTx, id: string): Promise<string[]> {
  return [id, ...(await tx.docs.descendants(id)).map((d) => d.id)];
}

// Purges a trashed document's subtree and the attachments that belong to it. `attachments`: the
// workspace's attachments (trashed ones included) when the caller has listed them already.
export async function purgeDocuments(
  ctx: MutationContext,
  root: Document,
  attachments?: readonly Attachment[],
): Promise<{ docIds: string[]; attachmentIds: string[] }> {
  const docIds = await subtreeIds(ctx.tx, root.id);
  const attachmentIds: string[] = [];
  if (ctx.tx.attachments) {
    const owned = new Set(docIds);
    for (const a of attachments ??
      (await ctx.tx.attachments.list(root.workspaceId, { includeDeleted: true }))) {
      if (!a.documentId || !owned.has(a.documentId)) continue;
      await purgeAttachmentRow(ctx, a.id);
      attachmentIds.push(a.id);
    }
  }
  await ctx.tx.threads?.purgeFor(docIds);
  await ctx.tx.favorites?.purgeFor(docIds);
  await ctx.tx.docs.purge(docIds);
  ctx.emit(
    "doc.purged",
    root.workspaceId,
    { id: root.id, purgedIds: docIds },
    { title: root.title },
  );
  return { docIds, attachmentIds };
}

export async function purgeAttachmentRow(ctx: MutationContext, id: string): Promise<void> {
  const attachments = ctx.tx.attachments ?? unsupported("Attachments");
  const row = await attachments.get(id);
  if (!row) return;
  await attachments.purge(id);
  // `bytesRemoved`: no row uses these bytes any more. They are not deleted here (an upload of the
  // same bytes may be reusing them right now); `collectBlobs` deletes them once that stays true.
  const bytesRemoved = (await attachments.countBySha256(row.sha256)) === 0;
  ctx.emit(
    "attachment.purged",
    row.workspaceId,
    { id, sha256: row.sha256, bytesRemoved },
    { title: row.filename },
  );
}

// How to undo a body change. The whole previous body when that is small or the change is large;
// otherwise one edit that turns the new body back into the old one (with enough context to match
// once) guarded by the new body's version, so the journal does not hold a copy of every large
// document per save (LYD-170). If the body changed in between, the undo is a conflict and is
// dropped rather than applied to text it was not made for.
export function bodyInverse(
  id: string,
  previous: string,
  next: string,
  nextVersion: string,
):
  | { id: string; markdown: string }
  | {
      id: string;
      edits: { oldStr: string; newStr: string; replaceAll: false }[];
      expectedVersion: string;
    } {
  const full = { id, markdown: previous };
  if (previous.length < 1024) return full;
  const edit = inverseEdit(previous, next);
  if (!edit || edit.oldStr.length + edit.newStr.length >= previous.length / 2) return full;
  return { id, edits: [{ ...edit, replaceAll: false }], expectedVersion: nextVersion };
}

// One exact-string edit turning `next` into `previous`: the differing middle, widened until it
// occurs exactly once in `next`. null when no such edit exists (`next` is empty).
export function inverseEdit(
  previous: string,
  next: string,
): { oldStr: string; newStr: string } | null {
  const { start: prefix, end: suffix } = sharedEnds(previous, next);
  let from = prefix;
  let to = next.length - suffix;
  for (let grow = 16; ; grow *= 2) {
    const oldStr = next.slice(from, to);
    const at = oldStr ? next.indexOf(oldStr) : -1;
    if (oldStr && next.indexOf(oldStr, at + 1) === -1) {
      return { oldStr, newStr: previous.slice(from, previous.length - (next.length - to)) };
    }
    if (from === 0 && to === next.length) return null;
    from = Math.max(0, from - grow);
    to = Math.min(next.length, to + grow);
  }
}

export const docHandlers: Handlers<Operations> = {
  async "doc.create"(ctx, input) {
    // An id minted here is new; one given in the input may be taken.
    const id = input.id ?? ctx.ids.uuid();
    if (input.id && (await ctx.tx.docs.get(id))) {
      throw new LydieError("conflict", `Document ${id} already exists`);
    }
    if (input.parentId) await requireParent(ctx.tx, input.workspaceId, input.parentId);
    const { sortKey } = await placePage(ctx, input.workspaceId, input.parentId, input);
    const properties = await nameRowOptions(ctx, input.parentId, input.properties);
    if (properties !== input.properties) ctx.pin({ properties });
    const doc: Document = {
      id,
      workspaceId: input.workspaceId,
      parentId: input.parentId,
      title: input.title,
      sortKey,
      properties,
      createdAt: ctx.now,
      updatedAt: ctx.now,
      deletedAt: null,
      createdBy: ctx.actorRef,
      updatedBy: ctx.actorRef,
    };
    await ctx.tx.docs.insert(doc);
    ctx.pin({ id, sortKey });
    // A page added to a collection (its values are not changes: see database/automations.ts).
    if (doc.parentId) {
      ctx.rowChanged?.({
        databaseId: doc.parentId,
        rowId: id,
        added: true,
        before: doc.properties,
        after: doc.properties,
      });
    }
    ctx.inverse("doc.delete", { id });
    ctx.emit("doc.created", doc.workspaceId, { document: doc });
    await ctx.tx.links.resolveDangling(doc.workspaceId, linkKey(doc.title), doc.id);
    // A minted id has no body, links or blocks anywhere. A given one may have rows left on this
    // device (a body kept after access was lost): those are replaced.
    const fresh = input.id === undefined;
    if (input.markdown !== undefined) await writeBody(ctx, doc, input.markdown, null, { fresh });
    else if (mayLink(doc.properties)) await indexLinks(ctx, doc, null, { fresh });
    await syncRowRelations(ctx, null, doc);
    return doc;
  },

  async "doc.rename"(ctx, input) {
    const doc = await requireLive(ctx.tx, input.id);
    if (doc.title === input.title) return doc;
    const patch = { title: input.title, updatedAt: ctx.now, updatedBy: ctx.actorRef };
    await ctx.tx.docs.update(doc.id, patch);
    const [from, to] = [linkKey(doc.title), linkKey(input.title)];
    const waiting = async (key: string) =>
      (await ctx.tx.links.danglingFrom?.(doc.workspaceId, key)) ?? [];
    // Those stay as they are when the title comes back.
    const passedOver = await waiting(from);
    const released = input.links ? await releaseLinks(ctx, doc.id, from, input.links.release) : [];
    const caught = input.links ? input.links.catch : await waiting(to);
    ctx.inverse("doc.rename", {
      id: doc.id,
      title: doc.title,
      ...(caught.length + released.length + passedOver.length > 0
        ? { links: { release: caught, catch: released } }
        : {}),
    });
    ctx.emit("doc.renamed", doc.workspaceId, {
      id: doc.id,
      title: input.title,
      previousTitle: doc.title,
    });
    if (input.links) await catchLinks(ctx, doc.id, to, caught);
    else await ctx.tx.links.resolveDangling(doc.workspaceId, to, doc.id);
    return { ...doc, ...patch };
  },

  async "doc.move"(ctx, input) {
    const doc = await requireLive(ctx.tx, input.id);
    if (input.parentId) {
      await requireParent(ctx.tx, doc.workspaceId, input.parentId);
      if (input.parentId === doc.id) {
        throw new LydieError("invalid_input", "A document cannot be moved into its own subtree");
      }
      const above = ctx.tx.docs.ancestors
        ? await ctx.tx.docs.ancestors(input.parentId)
        : await walkUp(ctx.tx, input.parentId);
      if (above.some((d) => d.id === doc.id)) {
        throw new LydieError("invalid_input", "A document cannot be moved into its own subtree");
      }
    }
    const { sortKey, back } = await placePage(ctx, doc.workspaceId, input.parentId, input, doc);
    if (sortKey === doc.sortKey && input.parentId === doc.parentId) return doc;
    const patch = {
      parentId: input.parentId,
      sortKey,
      updatedAt: ctx.now,
      updatedBy: ctx.actorRef,
    };
    await ctx.tx.docs.update(doc.id, patch);
    await relinkMoved(ctx, doc, input.parentId);
    ctx.pin({ sortKey });
    ctx.inverse("doc.move", { id: doc.id, parentId: doc.parentId, sortKey: back });
    if (input.parentId && input.parentId !== doc.parentId) {
      ctx.rowChanged?.({
        databaseId: input.parentId,
        rowId: doc.id,
        added: true,
        before: doc.properties,
        after: doc.properties,
      });
    }
    ctx.emit("doc.moved", doc.workspaceId, {
      id: doc.id,
      parentId: input.parentId,
      sortKey,
      previousParentId: doc.parentId,
    });
    return { ...doc, ...patch };
  },

  async "doc.delete"(ctx, input) {
    const doc = await requireDoc(ctx.tx, input.id);
    if (doc.deletedAt) return { id: doc.id, deletedAt: doc.deletedAt, deletedIds: [] };
    const live = (await ctx.tx.docs.descendants(doc.id)).filter((d) => !d.deletedAt);
    const deletedIds = [doc.id, ...live.map((d) => d.id)];
    const { backUnder } = input;
    let deletedAt = ctx.now;
    if (backUnder) {
      const parent = await ctx.tx.docs.get(backUnder);
      if (doc.parentId !== null)
        throw new LydieError("conflict", `${doc.id} is under another page by now`);
      if (!parent?.deletedAt || parent.workspaceId !== doc.workspaceId)
        throw new LydieError("conflict", `${backUnder} is not in the trash`);
      const above = await (ctx.tx.docs.ancestors ?? ((id) => walkUp(ctx.tx, id)))(parent.id);
      if ([parent, ...above].some((d) => d.id === doc.id))
        throw new LydieError("invalid_input", "A document cannot be moved into its own subtree");
      if (input.backTogether) ({ deletedAt } = parent);
    }
    const patch = { deletedAt, updatedAt: ctx.now, updatedBy: ctx.actorRef };
    await updateAll(ctx.tx, deletedIds, patch);
    if (backUnder) {
      await ctx.tx.docs.update(doc.id, {
        parentId: backUnder,
        sortKey: input.backAt ?? doc.sortKey,
      });
      await relinkMoved(ctx, doc, backUnder);
    }
    ctx.inverse("doc.restore", { id: doc.id });
    ctx.emit("doc.deleted", doc.workspaceId, { id: doc.id, deletedIds });
    return { id: doc.id, deletedAt, deletedIds };
  },

  async "doc.restore"(ctx, input) {
    const doc = await requireDoc(ctx.tx, input.id);
    if (!doc.deletedAt) return doc;
    // Restore what was deleted together with it, not descendants deleted separately before.
    const together = (await ctx.tx.docs.descendants(doc.id)).filter(
      (d) => d.deletedAt === doc.deletedAt,
    );
    let { parentId, sortKey } = doc;
    let parentDeletedAt: string | null | undefined;
    if (parentId) {
      const parent = await ctx.tx.docs.get(parentId);
      parentDeletedAt = parent?.deletedAt;
      if (!parent || parent.deletedAt) {
        parentId = null;
        sortKey = await placeKey(ctx.tx, doc.workspaceId, null, {}, doc.id);
      }
    }
    const stamp = { updatedAt: ctx.now, updatedBy: ctx.actorRef };
    await ctx.tx.docs.update(doc.id, { parentId, sortKey, deletedAt: null, ...stamp });
    await relinkMoved(ctx, doc, parentId);
    await updateAll(
      ctx.tx,
      together.map((d) => d.id),
      { deletedAt: null, ...stamp },
    );
    await wakeLinks(ctx, [doc, ...together]);
    const { parentId: from } = doc;
    ctx.inverse("doc.delete", {
      id: doc.id,
      ...(from && parentId !== from
        ? {
            backUnder: from,
            backAt: doc.sortKey,
            backTogether: parentDeletedAt === doc.deletedAt,
          }
        : {}),
    });
    ctx.emit("doc.restored", doc.workspaceId, {
      id: doc.id,
      restoredIds: [doc.id, ...together.map((d) => d.id)],
    });
    return { ...doc, parentId, sortKey, deletedAt: null, ...stamp };
  },

  async "doc.purge"(ctx, input) {
    const doc = await ctx.tx.docs.get(input.id);
    if (!doc) return { purgedIds: [] };
    if (!doc.deletedAt) {
      throw new LydieError("invalid_input", `Document ${doc.id} is not in the trash`, {
        hint: "Delete it with doc.delete first.",
      });
    }
    return { purgedIds: (await purgeDocuments(ctx, doc)).docIds };
  },

  async "doc.setProperties"(ctx, input) {
    const doc = await requireLive(ctx.tx, input.id);
    const set = await nameRowOptions(ctx, doc.parentId, input.set);
    if (set !== input.set) ctx.pin({ set });
    const properties: Properties = { ...doc.properties, ...set };
    for (const key of input.unset) delete properties[key];
    const changed = [...new Set([...Object.keys(input.set), ...input.unset])].filter(
      (key) =>
        JSON.stringify(ownValue(doc.properties, key)) !== JSON.stringify(ownValue(properties, key)),
    );
    if (changed.length === 0) return doc;
    const patch = { properties, updatedAt: ctx.now, updatedBy: ctx.actorRef };
    await ctx.tx.docs.update(doc.id, patch);
    const unlinked = await relinkProperties(
      ctx,
      { ...doc, ...patch },
      doc.properties,
      input.linkTargets,
    );
    ctx.emit(
      "doc.propertiesChanged",
      doc.workspaceId,
      { id: doc.id, properties },
      { keys: changed },
    );
    // A row's two-way relation values also change the other end, and are restored exactly by the
    // inverses that records.
    const covered = await syncRowRelations(ctx, doc, { ...doc, ...patch });
    const before: Properties = {};
    const unset: string[] = [];
    for (const key of changed) {
      if (covered.has(key)) continue;
      if (Object.hasOwn(doc.properties, key)) before[key] = ownValue(doc.properties, key)!;
      else unset.push(key);
    }
    if (Object.keys(before).length > 0 || unset.length > 0) {
      ctx.inverse("doc.setProperties", {
        id: doc.id,
        set: before,
        unset,
        ...withTargets(unlinked),
      });
    }
    return { ...doc, ...patch };
  },

  async "doc.deletePropertyValue"(ctx, input) {
    const { workspaceId, key, value } = input;
    const candidates = ctx.tx.docs.withPropertyValue
      ? await ctx.tx.docs.withPropertyValue(workspaceId, key, value)
      : await ctx.tx.docs.tree(workspaceId, { includeDeleted: false });
    const governed = new Map<string, Promise<boolean>>();
    const isGoverned = (parentId: string) => {
      let known = governed.get(parentId);
      if (!known) {
        known = (async () => {
          const database = await ctx.tx.databases?.get(parentId);
          if (!database || database.deletedAt) return false;
          const properties = await ctx.tx.databases!.properties(parentId);
          return properties.some((p) => p.key === key);
        })();
        governed.set(parentId, known);
      }
      return known;
    };
    const updated: string[] = [];
    for (const doc of [...candidates].sort((a, b) => a.id.localeCompare(b.id))) {
      if (doc.workspaceId !== workspaceId || doc.deletedAt) continue;
      const current = ownValue(doc.properties, key);
      const list = Array.isArray(current) ? current : null;
      if (list ? !list.includes(value) : current !== value) continue;
      if (doc.parentId && (await isGoverned(doc.parentId))) continue;
      const rest = list?.filter((v) => v !== value) ?? [];
      await ctx.exec(
        "doc.setProperties",
        rest.length > 0 ? { id: doc.id, set: { [key]: rest } } : { id: doc.id, unset: [key] },
      );
      updated.push(doc.id);
    }
    return { updated };
  },

  async "doc.updateBody"(ctx, input) {
    const doc = await requireLive(ctx.tx, input.id);
    const stored = await ctx.tx.bodies.get(doc.id);
    const current = stored ?? { markdown: "", version: bodyVersion("") };
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      throw new LydieError("conflict", "The body changed since it was read", {
        hint: "Fetch the document again and retry with the new version.",
        details: { currentVersion: current.version },
      });
    }
    const { markdown, warnings } =
      input.markdown !== undefined
        ? { markdown: input.markdown, warnings: [] }
        : applyEdits(current.markdown, input.edits ?? []);
    if (stored && markdown === stored.markdown) {
      return { document: doc, version: current.version, warnings };
    }
    const { version, unlinked } = await writeBody(ctx, doc, markdown, stored?.markdown ?? null, {
      targets: input.linkTargets,
    });
    const stamp = bodyStamp(ctx, doc);
    if (stamp) await ctx.tx.docs.update(doc.id, stamp);
    ctx.inverse("doc.updateBody", {
      ...bodyInverse(doc.id, current.markdown, markdown, version),
      ...withTargets(unlinked),
    });
    // A whole large body as input: journal the edit it amounts to instead (LYD-244).
    if (input.markdown !== undefined) {
      const forward = bodyInverse(doc.id, markdown, current.markdown, current.version);
      ctx.journal?.("edits" in forward ? forward : input);
      // For the server, whose page may have moved on: it merges instead of replacing what others wrote.
      ctx.pin({ base: current.markdown });
    }
    return { document: { ...doc, ...stamp }, version, warnings };
  },

  // Composite: title, properties, then the body. The body goes last because a hosted body write
  // reaches collab before the transaction commits; whatever can still fail runs before it.
  async "doc.update"(ctx, input) {
    let doc = await requireLive(ctx.tx, input.id);
    if (input.title !== undefined && input.title !== doc.title) {
      doc = (await ctx.exec("doc.rename", { id: doc.id, title: input.title })) as Document;
    }
    const set = input.properties ?? {};
    const unset = input.unset ?? [];
    let added: Pick<OutputOf<Operations["database.writeRows"]>, "addedOptions"> = {};
    if (Object.keys(set).length > 0 || unset.length > 0) {
      // A row's values are checked against its database, as write_database_rows does.
      const database = doc.parentId ? await ctx.tx.databases?.get(doc.parentId) : null;
      if (database && !database.deletedAt) {
        const { addedOptions } = (await ctx.exec("database.writeRows", {
          databaseId: database.id,
          rows: [{ id: doc.id, values: set, unset }],
        })) as OutputOf<Operations["database.writeRows"]>;
        if (addedOptions) added = { addedOptions };
        doc = await requireLive(ctx.tx, doc.id);
      } else {
        doc = (await ctx.exec("doc.setProperties", { id: doc.id, set, unset })) as Document;
      }
    }
    if (input.markdown === undefined && input.edits === undefined) {
      return { document: doc, version: null, warnings: [], ...added };
    }
    const written = (await ctx.exec("doc.updateBody", {
      id: doc.id,
      ...(input.markdown !== undefined ? { markdown: input.markdown } : { edits: input.edits }),
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    })) as { document: Document; version: string; warnings: Warning[] };
    return { ...written, ...added };
  },

  // The version operations read the `Versions` port in their prepare step (`docPrepares`),
  // outside the transaction; the handlers use what it found.
  async "doc.listVersions"(ctx) {
    return { versions: ctx.prepared as DocumentVersion[] };
  },

  async "doc.getVersion"(ctx) {
    return ctx.prepared as { version: DocumentVersion; markdown: string };
  },

  // A restore is a body write like any other (same index, event and inverse), so undo puts the
  // previous body back exactly. Version ids belong to the backend that keeps them: a provider
  // with `restore` (a hosted workspace's server) restores there, and this records the step.
  async "doc.restoreVersion"(ctx, input) {
    const prepared = ctx.prepared as PreparedRestore;
    const doc = await requireLive(ctx.tx, input.id);
    if ("restored" in prepared) {
      const { restored } = prepared;
      ctx.ranRemotely?.();
      ctx.emit(
        "doc.bodyUpdated",
        doc.workspaceId,
        { id: doc.id, version: restored.version },
        { title: doc.title },
      );
      if (restored.previousVersionId) {
        ctx.inverse("doc.restoreVersion", { id: doc.id, versionId: restored.previousVersionId });
      }
      return restored;
    }
    const { found } = prepared;
    const stored = await ctx.tx.bodies.get(doc.id);
    const current = stored ?? { markdown: "", version: bodyVersion("") };
    if (found.markdown === current.markdown) {
      return { versionId: found.version.id, previousVersionId: null, version: current.version };
    }
    // Changed since the prepare step kept it: `record` keeps the body replaced as before_write.
    const previousVersionId =
      current.markdown === prepared.checkpointed ? prepared.previousVersionId : null;
    const { version, unlinked } = await writeBody(
      ctx,
      doc,
      found.markdown,
      stored?.markdown ?? null,
      {
        restoredFrom: input.versionId,
      },
    );
    await ctx.tx.docs.update(doc.id, { updatedAt: ctx.now, updatedBy: ctx.actorRef });
    ctx.inverse("doc.updateBody", {
      ...bodyInverse(doc.id, current.markdown, found.markdown, version),
      ...withTargets(unlinked),
    });
    return { versionId: null, previousVersionId, version };
  },

  async "doc.get"(ctx, input) {
    const document = await requireDoc(ctx.tx, input.id);
    const body = input.includeBody ? await ctx.tx.bodies.get(document.id) : null;
    const threads = input.includeBody ? await openThreads(ctx.tx, document.id) : [];
    return threads.length > 0 ? { document, body, threads } : { document, body };
  },

  async "doc.listTree"(ctx, input) {
    if (input.rootId) await requireDoc(ctx.tx, input.rootId);
    const entries = await ctx.tx.docs.tree(input.workspaceId, {
      includeDeleted: input.includeDeleted,
      ...(input.rootId ? { rootId: input.rootId } : {}),
    });
    const { items, ...next } = pageOf(entries, offsetOf(input.cursor), input.limit);
    return { entries: items, ...next };
  },

  async "doc.listChildren"(ctx, input) {
    const parentId = input.parentId ?? null;
    if (parentId) await requireDoc(ctx.tx, parentId);
    const options = { includeDeleted: input.includeDeleted };
    return { entries: await ctx.tx.docs.childEntries(input.workspaceId, parentId, options) };
  },

  async "doc.search"(ctx, input) {
    const { workspaceId, query, limit } = input;
    const from = offsetOf(input.cursor);
    // One more than is asked for tells whether there is another page.
    const found = await (ctx.tx.search ?? ctx.search).query({
      workspaceId,
      query,
      limit: from + limit + 1,
    });
    const { items, ...next } = pageOf(found, from, limit);
    return { hits: items, ...next };
  },

  async "doc.backlinks"(ctx, input) {
    await requireDoc(ctx.tx, input.id);
    const { limit, offset } = input;
    const { links } = ctx.tx;
    if (limit === undefined && offset === undefined)
      return { backlinks: await links.backlinks(input.id) };
    if (links.backlinksPage)
      return { backlinks: await links.backlinksPage(input.id, { limit, offset }) };
    const all = await links.backlinks(input.id);
    const from = offset ?? 0;
    const sources = [...new Set(all.map((link) => link.source.id))];
    const wanted = new Set(sources.slice(from, limit === undefined ? undefined : from + limit));
    return { backlinks: all.filter((link) => wanted.has(link.source.id)) };
  },

  async "doc.outgoingLinks"(ctx, input) {
    await requireDoc(ctx.tx, input.id);
    if (ctx.tx.links.outgoing) return { links: await ctx.tx.links.outgoing(input.id) };
    if (!ctx.tx.links.from) unsupported("Outgoing links");
    const rows = await ctx.tx.links.from(input.id);
    const targets = new Map<string, Awaited<ReturnType<typeof ctx.tx.docs.get>>>();
    for (const r of rows) {
      if (r.targetId && !targets.has(r.targetId)) {
        targets.set(r.targetId, await ctx.tx.docs.get(r.targetId));
      }
    }
    const ordered = [...rows].sort(
      (a, b) =>
        Number(Boolean(a.sourceProperty)) - Number(Boolean(b.sourceProperty)) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return {
      links: ordered.map((r) => {
        const t = r.targetId ? targets.get(r.targetId) : null;
        return {
          id: r.id,
          kind: r.kind,
          syntax: r.syntax,
          targetRef: r.targetRef,
          targetHeading: r.targetHeading,
          targetBlockId: r.targetBlockId,
          sourceBlockId: r.sourceBlockId,
          sourceProperty: r.sourceProperty ?? null,
          target:
            t && !t.deletedAt
              ? {
                  id: t.id,
                  title: t.title,
                  parentId: t.parentId,
                  workspaceId: t.workspaceId,
                  icon: typeof t.properties.icon === "string" ? t.properties.icon : null,
                }
              : null,
        };
      }),
    };
  },

  async "doc.blockBacklinks"(ctx, input) {
    await requireDoc(ctx.tx, input.id);
    const backlinks = ctx.tx.links.blockBacklinks
      ? await ctx.tx.links.blockBacklinks(input.id, input.blockId)
      : (await ctx.tx.links.backlinks(input.id)).filter((b) => b.targetBlockId === input.blockId);
    return { backlinks };
  },

  async "doc.unlinkedMentions"(ctx, input) {
    const doc = await requireDoc(ctx.tx, input.id);
    const search = ctx.tx.search ?? ctx.search;
    const aliases = doc.properties.aliases;
    const phrases = [doc.title, ...(Array.isArray(aliases) ? aliases : [])];
    const mentions = await search.mentions({
      workspaceId: doc.workspaceId,
      targetId: doc.id,
      phrases,
      limit: input.limit,
    });
    return { mentions };
  },

  async "doc.unresolvedLinks"(ctx, input) {
    return { links: await ctx.tx.links.unresolved(input.workspaceId) };
  },
};

type PreparedRestore =
  | { restored: RestoredVersion }
  | {
      found: { version: DocumentVersion; markdown: string };
      // The body as the prepare step read it, and the version keeping it (null: none needed).
      checkpointed: string;
      previousVersionId: string | null;
    };

const versionNotFound = (versionId: string) =>
  new LydieError("not_found", `Version ${versionId} not found`);

// The version operations' calls to the `Versions` port, made before their transaction: snapshots
// kept in the same database (a browser workspace) cannot be read while the runtime holds it, and
// a hosted workspace's versions are on the server.
export const docPrepares: Prepares<Operations> = {
  async "doc.listVersions"(ctx, input) {
    const versions = ctx.versions ?? unsupported("Version history");
    await ctx.read((tx) => requireDoc(tx, input.id));
    return versions.list(input.id, input.limit);
  },

  async "doc.getVersion"(ctx, input) {
    const versions = ctx.versions ?? unsupported("Version history");
    await ctx.read((tx) => requireDoc(tx, input.id));
    const found = await versions.get(input.id, input.versionId);
    if (!found) throw versionNotFound(input.versionId);
    return found;
  },

  async "doc.restoreVersion"(ctx, input): Promise<PreparedRestore> {
    const versions = ctx.versions ?? unsupported("Version history");
    await ctx.read((tx) => requireLive(tx, input.id));
    if (versions.restore) {
      const restored = await versions.restore(input.id, input.versionId);
      if (!restored) throw versionNotFound(input.versionId);
      return { restored };
    }
    const found = await versions.get(input.id, input.versionId);
    if (!found) throw versionNotFound(input.versionId);
    const current = (await ctx.read((tx) => tx.bodies.get(input.id)))?.markdown ?? "";
    const previousVersionId =
      found.markdown === current
        ? null
        : ((await versions.checkpoint?.(input.id, current, ctx.now)) ?? null);
    return { found, checkpointed: current, previousVersionId };
  },
};

// One patch for several documents, in one round trip.
async function updateAll(tx: DbTx, ids: readonly string[], patch: DocPatch): Promise<void> {
  if (ids.length > 0) await tx.docs.updateMany(ids.map((id) => ({ id, patch })));
}

async function walkUp(tx: DbRead, id: string): Promise<Document[]> {
  const out: Document[] = [];
  for (let cursor: string | null = id; cursor;) {
    const doc = await requireDoc(tx, cursor);
    out.push(doc);
    cursor = doc.parentId;
  }
  return out;
}
