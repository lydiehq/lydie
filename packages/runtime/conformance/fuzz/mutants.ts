// Bugs a port of the core or of a store could have, one per copy of the runtime. The recordings
// must find every one. One the fuzzer misses says what its generator seldom makes.
export type Edit = { file: string; find: string; replace: string };

export const mutants: Record<string, Edit> = {
  "store: children leave equal sort keys in insertion order": {
    file: "memory/index.ts",
    find: "a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0",
    replace: "a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0",
  },
  "store: a purge leaves links aimed at what is gone": {
    file: "memory/index.ts",
    find: "else if (link.targetId && gone.has(link.targetId)) link.targetId = null;",
    replace: "",
  },
  "store: a purge forgets the views of a database": {
    file: "memory/index.ts",
    find: "for (const [vid, v] of state.views) if (gone.has(v.databaseId)) state.views.delete(vid);",
    replace: "",
  },
  "store: links waiting for a title are resolved in every workspace": {
    file: "memory/index.ts",
    find: "link.workspaceId === workspaceId &&\n            link.targetId === null &&",
    replace: "link.targetId === null &&",
  },
  "store: backlinks from the trash are listed": {
    file: "memory/index.ts",
    find: "if (link.targetId !== targetId || !doc || doc.deletedAt) continue;",
    replace: "if (link.targetId !== targetId || !doc) continue;",
  },
  "store: the trash counts what was deleted earlier": {
    file: "memory/index.ts",
    find: "if (c.parentId === id && c.deletedAt === d.deletedAt) {",
    replace: "if (c.parentId === id && c.deletedAt) {",
  },
  "store: a duplicated ^id keeps its last block": {
    file: "memory/index.ts",
    find: "new Map([...blocks].reverse().map(",
    replace: "new Map([...blocks].map(",
  },
  "doc.restore: brings back children deleted before it": {
    file: "handlers/doc.ts",
    find: "(d) => d.deletedAt === doc.deletedAt,",
    replace: "(d) => d.deletedAt !== null,",
  },
  "doc.restore: stays under a parent in the trash": {
    file: "handlers/doc.ts",
    find: "if (!parent || parent.deletedAt) {\n        parentId = null;",
    replace: "if (!parent) {\n        parentId = null;",
  },
  "doc.delete: leaves the pages below": {
    file: "handlers/doc.ts",
    find: "const deletedIds = [doc.id, ...live.map((d) => d.id)];",
    replace: "const deletedIds = [doc.id, ...live.slice(1).map((d) => d.id)];",
  },
  "doc.move: undo leaves the page at its new place among its siblings": {
    file: "handlers/doc.ts",
    find: 'ctx.inverse("doc.move", { id: doc.id, parentId: doc.parentId, sortKey: doc.sortKey });',
    replace: 'ctx.inverse("doc.move", { id: doc.id, parentId: doc.parentId, sortKey });',
  },
  "doc.setProperties: undo does not take away a new property": {
    file: "handlers/doc.ts",
    find: "else unset.push(key);",
    replace: "",
  },
  "doc.updateBody: saves of a minute and a second later are not stamped": {
    file: "handlers/doc.ts",
    find: "age >= 0 && age < BODY_STAMP_MS",
    replace: "age >= 0 && age <= BODY_STAMP_MS + 1000",
  },
  "links: a renamed page loses the links written before": {
    file: "handlers/doc.ts",
    find: "kept: live.has(before) ? before : undefined,",
    replace: "kept: undefined,",
  },
  "links: of several pages with a title, the last one": {
    file: "links.ts",
    find: "return matching.sort((a, b) => a.folder.length - b.folder.length)[0]!.doc.id;",
    replace: "return matching.sort((a, b) => a.folder.length - b.folder.length).at(-1)!.doc.id;",
  },
  "position: beforeId looks at the first sibling only": {
    file: "position.ts",
    find: "return { lower: lower[lower.length - 1] ?? null, upper: key };",
    replace: "return { lower: lower[0] ?? null, upper: key };",
  },
  "relations: a limit of one keeps the new link and not the old": {
    file: "database/two-way.ts",
    find: "const keep = own.length > 0 ? own : list.slice(0, 1);",
    replace: "const keep = list.slice(-1);",
  },
  "database.duplicateRows: the copy keeps its number": {
    file: "handlers/database.ts",
    find: "for (const p of [...relations, ...uniqueIds]) delete own[p.key];",
    replace: "for (const p of relations) delete own[p.key];",
  },
  "database.duplicateRows: copies go to the end": {
    file: "handlers/database.ts",
    find: "...(body ? { markdown: body.markdown } : {}),\n        afterId: row.id,",
    replace: "...(body ? { markdown: body.markdown } : {}),",
  },
  "database.updateOption: undo forgets the filters it renamed": {
    file: "handlers/database.ts",
    find: 'ctx.inverse("database.updateView", { id: v.id, config: differing(v.config, config) });\n    views = true;',
    replace: "views = true;",
  },
  "database.deleteRows: takes any page": {
    file: "handlers/database.ts",
    find:
      "const row = await requireDoc(ctx.tx, rowId);\n      if (row.parentId !== database.id)\n" +
      '        throw new LydieError("invalid_input", `${rowId} is not a row of this database`);\n' +
      '      const out = (await ctx.exec("doc.delete"',
    replace: 'const out = (await ctx.exec("doc.delete"',
  },
  "views: a number equal to an lte filter is left out": {
    file: "database/view.ts",
    find: "return n <= num(first);",
    replace: "return n < num(first);",
  },
  "versions: a save after the ten minutes still joins the last version": {
    file: "versions.ts",
    find: "Date.parse(at) - Date.parse(head.startedAt) < windowMs",
    replace: "Date.parse(at) - Date.parse(head.createdAt) < windowMs",
  },
  "purge: the threads of pages below stay": {
    file: "handlers/doc.ts",
    find: "await ctx.tx.threads?.purgeFor(docIds);",
    replace: "await ctx.tx.threads?.purgeFor([root.id]);",
  },
  "undo: merged edits are undone oldest first": {
    file: "history.ts",
    find: "inverse: [...step.inverse, ...top.inverse],",
    replace: "inverse: [...top.inverse, ...step.inverse],",
  },
  "activity: a merged row keeps its first time": {
    file: "activity.ts",
    find: "lastAt: at > previous.lastAt ? at : previous.lastAt,",
    replace: "lastAt: previous.lastAt,",
  },
  "doc.move: relation links stay with a row moved out": {
    file: "handlers/doc.ts",
    find: "if (parentId === doc.parentId || !mayLink(doc.properties)) return;",
    replace: "return;",
  },
  "undo: settings put back are checked again": {
    file: "handlers/database.ts",
    find: "const { exact } = input;",
    replace: "const exact = false;",
  },
  "undo: a rename keeps the links it caught": {
    file: "handlers/doc.ts",
    find: "input.links ? await releaseLinks(ctx, doc.id, from, input.links.release) : []",
    replace: "[]",
  },
  "undo: puts a value over a newer one": {
    file: "undo-guard.ts",
    find: "if (known === undefined || !isLeft(known, place, was, since)) refuse();",
    replace: "",
  },
  "undo: a folder's tidying is someone else's": {
    file: "runtime.ts",
    find: "return docs.update(id, frame.tidies ? rest : patch);",
    replace: "return docs.update(id, patch);",
  },
  "undo: a definition saved as it was marks its parts": {
    file: "handlers/database.ts",
    find: "part.deletedAt !== null ||\n",
    replace: "true ||\n",
  },
  "undo: a tidied value is a newer one": {
    file: "undo-guard.ts",
    find: "?.find((each) => each.in > at);",
    replace: "?.find(() => false);",
  },
  "undo: takes away what someone else wrote in": {
    file: "undo-guard.ts",
    find: "if (others.length > 0 && !same) throw newer(step.op);",
    replace: "",
  },
};
