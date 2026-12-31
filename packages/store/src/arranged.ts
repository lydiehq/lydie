// The order, groups and summaries of the views being scrolled or paged through, so that a window of one
// reads its own pages and not the whole collection again.
import type { GroupKey, ViewResult } from "@lydie/contract";
import type { ViewQuery } from "@lydie/runtime";

type Row = Record<string, unknown>;
export type Read = (sql: string, params: unknown[]) => Promise<Row[]>;

// Documents by id, each with its change counter (`doc_versions`); null for an id without one.
export type DocVersions = Map<string, number | null>;

export type Arranged = Pick<ViewResult, "total" | "groups" | "summaries"> & {
  order: readonly { id: string; g: GroupKey; sg: GroupKey }[];
  // What it was read from besides the collection's own pages.
  related: DocVersions;
};

// `at`: the collection's change counter when it was asked for.
type Kept = {
  at: unknown;
  arranging: Promise<Arranged | null> | null;
  arranged: Arranged | null;
};
export type KeptViews = Map<string, Kept>;

const MAX_VIEWS = 20;
const MAX_PLACES = 200_000;

// What is different every moment: an answer to it is good once.
const NOW = /"relative":"now"|\bnow\s*\(|\brelative\s*\(/;

function keyOf({ window: _, now: __, ...view }: ViewQuery): string | null {
  const key = JSON.stringify(view);
  return NOW.test(key) ? null : key;
}

export async function versionOf(read: Read, databaseId: string): Promise<unknown> {
  const sql = "SELECT version FROM doc_parent_versions WHERE parent_id = ?";
  return (await read(sql, [databaseId]))[0]?.version ?? null;
}

export async function docVersions(read: Read, ids: readonly string[]): Promise<DocVersions> {
  const rows = await read(
    `SELECT i.value AS id, v.version AS version
     FROM json_each(?) i LEFT JOIN doc_versions v ON v.id = i.value`,
    [JSON.stringify(ids)],
  );
  return new Map(rows.map((r) => [String(r.id), r.version === null ? null : Number(r.version)]));
}

export async function haveMoved(read: Read, related: DocVersions): Promise<boolean> {
  if (related.size === 0) return false;
  const current = await docVersions(read, [...related.keys()]);
  return [...related].some(([id, was]) => current.get(id) !== was);
}

function keep(views: KeptViews, key: string, kept: Kept) {
  views.delete(key);
  views.set(key, kept);
  let places = 0;
  // The newest last.
  for (const [each, { arranged }] of [...views].reverse()) {
    places += arranged?.order.length ?? 0;
    if (each !== key && (places > MAX_PLACES || views.size > MAX_VIEWS)) views.delete(each);
  }
}

// The view as arranged, or null for the first window read of it since it changed, which costs less read as it
// is. `mayWait`: whether the caller may wait for someone else's reading of it: never one who holds a
// connection, which that reading may need.
export async function arrangedView(
  read: Read,
  q: ViewQuery,
  views: KeptViews,
  mayWait: boolean,
  arrange: (related: DocVersions) => Promise<Omit<Arranged, "related">>,
): Promise<Arranged | null> {
  const key = q.rowId || q.window.range ? null : keyOf(q);
  if (key === null) return null;
  const at = await versionOf(read, q.databaseId);
  const kept = views.get(key);
  if (
    !kept ||
    kept.at !== at ||
    (kept.arranged && (await haveMoved(read, kept.arranged.related)))
  ) {
    keep(views, key, { at, arranging: null, arranged: null });
    return null;
  }
  if (kept.arranged) {
    keep(views, key, kept);
    return kept.arranged;
  }
  if (kept.arranging) return mayWait ? kept.arranging : null;
  const work = async () => {
    const related: DocVersions = new Map();
    const arranged = { ...(await arrange(related)), related };
    // Written to meanwhile: it may be of before or of after.
    if ((await versionOf(read, q.databaseId)) !== at || (await haveMoved(read, related)))
      return null;
    kept.arranged = arranged;
    if (views.get(key) === kept) keep(views, key, kept);
    return arranged;
  };
  kept.arranging = work().finally(() => (kept.arranging = null));
  return kept.arranging;
}
