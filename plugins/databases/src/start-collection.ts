// Makes a starter's collections through operations: one transaction, one undo step.
import type { Backend, TransactionOps } from "@lydie/plugin-api";
import type { PropertyValue } from "@lydie/plugin-api/databases";

import type { Starter, StarterCollection, StarterPage } from "./starters.ts";

export async function startCollection(
  backend: Backend,
  starter: Starter,
  options: {
    parentId: string | null;
    scope: string;
    // The title each collection gets, by its key (unique among the workspace's collections).
    titles: ReadonlyMap<string, string>;
  },
): Promise<{ id: string; title: string }> {
  const workspaceId = backend.info.workspaceId;
  const titleOf = (c: StarterCollection) => options.titles.get(c.key) ?? c.title;
  return backend.transaction(
    "New collection",
    async (tx) => {
      const ids = new Map<string, string>();
      // Page ids by collection key and title, for the example pages' relations.
      const pageIds = new Map<string, string>();
      for (const collection of starter.collections) {
        const definition = await tx.database.create({
          workspaceId,
          parentId: options.parentId,
          title: titleOf(collection),
        });
        const databaseId = definition.database.id;
        ids.set(collection.key, databaseId);
        if (collection.properties.length > 0) {
          await tx.database.changeSchema({ databaseId, add: collection.properties });
        }
        for (const relation of collection.relations ?? []) {
          await tx.database.addProperty({
            databaseId,
            name: relation.name,
            type: "relation",
            reverseName: relation.reverseName,
            config: {
              relation: { databaseId: ids.get(relation.to)!, twoWay: true, limit: "one" },
            },
          });
        }
        // The view every collection is made with becomes the starter's first one.
        const [first, ...rest] = collection.views;
        if (first) {
          await tx.database.changeViews({
            databaseId,
            update: [{ view: definition.views[0]!.id, ...first }],
            add: rest,
          });
        }
        await writePages(tx, databaseId, collection, pageIds);
      }
      // Rollups last: they read a collection made later.
      for (const collection of starter.collections) {
        if (collection.rollups?.length) {
          await addRollups(tx, ids.get(collection.key)!, collection.rollups);
        }
      }
      const opens = starter.collections.find((c) => c.key === starter.opens)!;
      return { id: ids.get(opens.key)!, title: titleOf(opens) };
    },
    { scope: options.scope },
  );
}

async function writePages(
  tx: TransactionOps,
  databaseId: string,
  collection: StarterCollection,
  pageIds: Map<string, string>,
) {
  const templates = collection.templates ?? [];
  const pages = collection.pages ?? [];
  if (templates.length + pages.length === 0) return;
  const values = (page: StarterPage): Record<string, PropertyValue> => {
    const out = { ...page.values };
    for (const [name, titles] of Object.entries(page.links ?? {})) {
      const to = collection.relations?.find((r) => r.name === name)?.to;
      out[name] = titles.flatMap((title) => pageIds.get(`${to}/${title}`) ?? []);
    }
    return out;
  };
  const { rows } = await tx.database.writeRows({
    databaseId,
    rows: [...templates, ...pages].map((page) => ({
      title: page.title,
      values: values(page),
      ...(page.markdown ? { markdown: page.markdown } : {}),
    })),
  });
  if (templates.length > 0) {
    await tx.database.update({
      id: databaseId,
      templateIds: rows.slice(0, templates.length).map((r) => r.id),
    });
  }
  for (const row of rows.slice(templates.length)) {
    pageIds.set(`${collection.key}/${row.title}`, row.id);
  }
}

async function addRollups(
  tx: TransactionOps,
  databaseId: string,
  rollups: NonNullable<StarterCollection["rollups"]>,
) {
  const { properties } = await tx.database.get({ id: databaseId });
  for (const rollup of rollups) {
    const relation = properties.find((p) => p.type === "relation" && p.name === rollup.relation);
    const relatedId = relation?.config.relation?.databaseId;
    if (!relation || !relatedId) throw new Error(`No relation "${rollup.relation}"`);
    const related = await tx.database.get({ id: relatedId });
    const target = related.properties.find((p) => p.name === rollup.of);
    if (!target) throw new Error(`No property "${rollup.of}"`);
    await tx.database.addProperty({
      databaseId,
      name: rollup.name,
      type: "rollup",
      config: {
        rollup: {
          relationPropertyId: relation.id,
          targetPropertyId: target.id,
          function: rollup.function,
        },
      },
    });
  }
}
