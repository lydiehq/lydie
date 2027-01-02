# AGENTS.md - @lydie/store

The one local SQLite database, through the PowerSync client SDK (`@lydie/sync` connects it, for a hosted
workspace only). Owns the schema and its migrations, the domain queries and their live forms, sync
status, and the runtime's `Db`/`Search` ports. One implementation for every mode.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `@lydie/runtime`. `scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- The only package that writes SQL. Writes to PowerSync tables go through their views, never the
  `ps_data*` tables (only derived-table triggers and data migrations of synced tables touch those).
- Driver-specific imports stay in their entry points: `@powersync/node` and `better-sqlite3` only in
  `src/node.ts`, `@powersync/web` only in `src/web.ts`. The iOS app's driver is its own (`apps/ios/js/database.ts`).
- The search index has the words of a page, which `bodies.put` and `putMany` take as `words` (LYD-792). One
  saved without them is indexed as Markdown and marked; `Store.indexPlainText(textOf)`, which every app calls
  after opening, gives those their words in small batches (`src/plain-text.ts`).
- Schema changes follow "Migrations" below. Derived tables (`search_fts`, `search_map`, `doc_keys`) must
  stay rebuildable from the rows; bump `DERIVED_VERSION` in `src/derived.ts` when changing them.
- The SQLite ports and the memory ports in `@lydie/runtime/memory` must agree: `parity.test.ts` runs
  every operation and query on both and compares the results.
- `conformance.test.ts` plays the runtime's recordings on SQLite, and `fuzz.test.ts` a few random
  sequences on both. `bun test/fuzz.ts` does that for as long as you like
  (`packages/runtime/conformance/README.md`).
- Tests: `bun test` (`bun --filter=@lydie/store run test`); the web driver's tests get a DOM from
  `test/setup.ts` (preloaded via `bunfig.toml`). Do not use `expect(promise).rejects` with database
  promises: Bun's matcher waits without running macrotasks, and PowerSync settles them from a worker
  thread, so it hangs. Use `rejection(promise)` from `test-utils.ts`.
- `test/native.ts`: the store over SQLite in this process, as the iPhone app sets it up. The speed checks of
  `@lydie/host` (`bun run speed`) run on it.
- Benchmarks: `bun --filter=@lydie/store run bench` (`scripts/bench/store.bench.ts`, budgets
  enforced; not in the default run). Keep them green when changing queries.

## Public API

```ts
// "@lydie/store/node" — Electron main, CLI, MCP, tests
openNodeStore({ path, mode?: "local" | "synced", watchThrottleMs?, historyRetention?,
  activityRetentionDays?, maintenanceDelayMs? }): Promise<Store>
readSchemaVersion(path): number                 // read without PowerSync (pre-open check)
createDirectoryBlob(dir): Blob                  // content-addressed files <dir>/<ab>/<sha256>, with list()
// "@lydie/store/web" — OPFS via wa-sqlite
openWebStore({ dbFilename, mode?, vfs?, attempts?, retryDelayMs? }): Promise<Store & { persistent: boolean }>
  // vfs: WASQLiteVFS.InMemoryVfs: in memory on purpose; persistent false, no schema-version key
  // throws WebStoreOpenError { dbFilename, cause } after its attempts (StoreVersionError is not retried)
readWebDatabaseFiles(dbFilename): Promise<{ database: File | null; journal: File | null }>  // read-only
deleteWebDatabaseFiles(dbFilename): Promise<void>  // a database nothing has open; fails otherwise
// "@lydie/store/vite" — build-time fix for PowerSync's SimpleOpfsVFS; bundlers of the web driver must use it
powersyncOpfsFix()   // in `plugins` and `worker.plugins` (see "Web driver: OPFS" below)

// "@lydie/store"
createSchema(mode = "local"), SYNCED_TABLES, PLAIN_TABLES, createStore(db, options?),
createDbPort(db), createSearchPort(db), migrate(db, migrations?), MIGRATIONS, SCHEMA_VERSION,
StoreVersionError (code "newer_database"), assertOpenable(found), syncStateOf(mode, status)
type Store = {
  db; mode;                              // PowerSync database (sync peer only), "local" | "synced"
  ports: { db: Db; search: Search };     // createRuntime({ ...store.ports, actor })
  getDoc(id, { includeBody? }), listTree(ws, TreeOptions), search(ws, text, { limit? }), backlinks(id);
  query(q): Promise<T[]>;
  live(q, { throttleMs? }): LiveQuery<T>;  // { state: { data, isLoading, error }, subscribe, close }
                                           // re-runs on changes to `q.tables`; nothing is resolved at runtime
  status: { get(): StoreStatus; subscribe(fn) };   // StoreStatus below
  fileIndex: { list, putMany, remove, removeMany };
  oplog: { list({ limit? }), remove(ids), isEmpty() };   // the upload queue (AppliedOperation, oldest first)
  meta: { get(key), set(key, value), list(prefix) };  // `DbTx.meta.set` is the same in a transaction
                                                    // small local values (lydie_meta, keys stored as
                                                    // `app:<key>`, apart from the store's own; never synced)
  uploads: { get(id), list({ state? }), set(id, state, error?), remove(id) };   // attachment byte
    // upload state: local | uploading | uploaded | failed (retried) | rejected (never retried, not
    // pending; stored as failed with a "rejected: " error until the table's CHECK allows it)
  conflicts: { list(ws), set({ id, workspaceId, kind, details? }), clear(id) };
  layouts: { load(id), save(id, json), remove(id) };   // device-only; see @lydie/runtime/layout
  workspaces: { put({ id, name, slug? }) };   // a local workspace's own row (see Schema)
  versions: VersionStore;   // @lydie/runtime's, over `document_versions`: snapshots for version
                            // history where there is no folder (createSnapshotVersions(store.versions))
  queryView(ViewParams): Promise<ViewResult & { viewType }>;  // a database view, once
  liveView(ViewParams, { throttleMs? }): LiveView;   // LiveQuery<ViewItem> + result: ViewResult | null
  yjs: { load(docId), append(docId, update), replace(docId, state), clear(docId),
         setDirty(docId, dirty), dirty() };   // = @lydie/sync's YjsPersistence, over yjs_* tables
  maintenance: Promise<void>;   // pruning the journal and the activity log, emptying a local
                                // upload queue: started `maintenanceDelayMs` (2000) after open,
                                // off the first paint; settles when done or at close, never rejects
  close();   // idempotent; live queries and guard reads after it are refused
}
StoreStatus = { sync: "local-only" | "offline" | "connecting" | "syncing" | "synced" | "error",
  pendingOperations, pendingUploads, conflicts, lastSyncedAt, error }   // counts 0 in local mode

queries.listTree(ws, { rootId?, includeDeleted?, expanded? }) | children(ws, parentId) (+ childCount) |
  firstChildren(ws, parentId, { limit, space? }) (one level or sidebar section, cut off: the phone's Home) |
  documentsById(ids) | paths(ids) (each page and what is above it, with its place and whether it is a collection) |
  getDoc(id) | ancestors(id) ({ id, title } from the top down to the parent, at most 64, trashed ones
  included; stops below a page this device lacks) | recent(ws, { limit? }) (live documents by updated_at, newest first; default 20) | backlinks(id) | blockBacklinks(id, blockId) | unresolvedLinks(ws) |
  pagesWithValue(ws, key, value) (live pages whose `key` is the value or holds it, rows of a collection
  owning `key` left out; read from `doc_props`; also the runtime port `docs.withPropertyValue`) |
  unlinkedMentions(ws, targetId, phrases) | search(ws, text) | attachments(ws, { documentId?, includeDeleted? }) |
  databases(ws) (DatabaseSummary) | database(id) | databaseProperties(id, { includeDeleted? }) |
  databaseViews(id, { includeDeleted? }) | workspace(ws) (0/1 WorkspaceRow) | workspaceMembers(ws) | teamspaces(ws) |
  teamspaceMembers(teamspaceId) |
  teamspaceMemberships(ws, userId) (one person's rows: the teamspaces they are in) | grants(docId) | myAccess(docId) (DocumentAccess) |
  pageCopies(ws) (every page with its access and body version) | pendingOperations() | bodies(ws) |
  publicPages(ws) (pages with a live public link) | publicAccess(docId) (0/1: the nearest page
  whose link reaches it, through live, unrestricted pages; expiry checked when the query runs) |
  outgoingLinks(sourceId) (each target with `icon`, its `icon` property, or null)
  : StoreQuery<T> { name, sql, parameters, map, key, tables, guard?: Guard, content?(row) }
  // guard { sql, parameters, tables }: see "Live queries: guards"; content: what a row holds for
  // keeping identity (default its JSON; getDoc uses the body version, not the Markdown)
ViewParams = { databaseId, viewId?, view?: { type?, config? }, window?: ViewWindow, rowId?, me?, today?, timeZone? }
  // rowId: only that row, past the filters and also a template. Types from @lydie/contract/collection
ViewItem = { kind: "row", key, row: ViewRow } | { kind: "group", key, group: ViewGroup }
         | { kind: "meta", key: "meta", total, offset, viewType }   // rows in order, groups, meta
compileView(ViewQuery, part?), runViewQuery(read, ViewQuery, { related?, kept?, mayWait? }), createViews(db), rowKey(row), localToday(),
liveDefinition(store, id): LiveQuery<DatabaseDefinition>, queryDefinition(store, id)  // 0/1 row: a
  // database's settings, live properties and views; none once it is turned back into a page
createYjsStore(db), toBase64, fromBase64, createVersionStore(db)
toFtsQuery(text), toMentionQuery(phrases), DERIVED_TABLES
// Live queries keep unchanged rows as the same objects (wrap row components in memo).
```

Performance notes: paint the sidebar with `children` per expanded folder (or `listTree` with
`expanded`), not a watched full tree (a full-tree watcher re-runs ~90 ms per change at 15k docs).
Watched queries run unthrottled so an operation's repaint fits in a frame (see the bench).

## Schema

PowerSync tables (JSON-backed views). Synced in "synced" mode, local-only in "local" mode (columns match
the core's Postgres tables):

- `workspaces(id, name, image, slug, created_by, created_at, updated_at)` (`image`, `slug`: the
  picture and `/w/<slug>` of a cloud workspace). Unlike the other shared tables it has a row in
  local mode too: the workspace's own, written by `Store.workspaces.put({ id, name })` (a folder
  on every open; the browser's folder when its index has none) and renamed by `workspace.rename` (`workspaces` port)
- `workspace_members(id, workspace_id, user_id, role, user_name, user_email, user_image, created_at,
updated_at)`
- `teamspaces(id, workspace_id, name, description, icon, visibility, is_default, created_by, created_at,
updated_at)`, `teamspace_members(id, workspace_id, teamspace_id, user_id, role, created_at)`,
  `access_scope_members(id, scope_id, workspace_id, level)`, `document_grants(id, workspace_id,
document_id, principal_type, principal_id, level, scope_id, created_by, created_at, updated_at)`,
  `share_links(id, workspace_id, document_id, include_subpages, expires_at, scope_id, created_by,
created_at, updated_at)` (public links without token or password; migration 11 is an empty step
  for it) — hosted only (the core's client schema); empty in local mode.
- `documents(id, workspace_id, parent_id, title, sort_key, properties JSON, created_at, updated_at,
deleted_at, created_by, updated_by, teamspace_id, private_owner_id, restricted, scope_id)` — indexes
  (workspace_id, parent_id, sort_key, deleted_at, teamspace_id, private_owner_id), (parent_id, deleted_at):
  a level is filtered, and children are counted, without reading a row's JSON. No index starts with
  deleted_at (SQLite would prefer it over the tree index). The last four columns are hosted only.
  Declared indexes need no migration: PowerSync compares them with the file's at every open, of a local
  workspace too (`schema-indexes.test.ts`).
- `databases(id = document id, workspace_id, config JSON, created_at, updated_at, deleted_at,
created_by, updated_by)`, `database_properties(id, workspace_id, database_id, name, type, key, config
JSON, sort_key, …authorship, deleted_at)`, `database_views(id, workspace_id, database_id, name, type,
config JSON, sort_key, …authorship, deleted_at)` — see @lydie/contract's database entities.
- `body_versions(id = document id, workspace_id, version)`: which version each page's body is at on the server. Only
  a client that subscribes to the `body_versions` stream gets it (`@lydie/live-folder`); empty everywhere else.
- `favorites(id, workspace_id, document_id, created_at)`: one person's favorites, read by id
  (version 7: the order added). No user column: the core syncs each user only theirs and a
  hosted database is per user. Migration 13 is an empty step for it. `queries.favorites(ws)`;
  tests: `favorites.test.ts` (SQLite vs memory).
- `links(id, workspace_id, source_id, source_block_id, target_id, target_ref, target_key,
target_heading, target_block_id, kind, syntax)`
- `attachments(id, workspace_id, document_id, filename, content_type, size, sha256, status, created_at,
updated_at, deleted_at, created_by, updated_by)` (`status` hosted only: pending | ready)

Always local-only PowerSync tables: `document_bodies(id = doc id, workspace_id, markdown, version,
updated_at)`, `operation_log(id UUID, operation, input, actor, session_id, workspace_id, created_at,
version)` (the upload queue), `yjs_updates`, `yjs_snapshots`, `file_index(id = doc id, workspace_id, path,
mtime, size, hash, lca, indexed_at)`.

Plain SQLite tables owned by the migrations (`PLAIN_TABLES`), device-only, never synced:
`op_history` (the history journal: every applied operation with inverse, touches, actor, session,
group; pruned after open, by `maintenance`, after 30 days / 50k rows), `activity` (the activity log, migration 9: id,
workspace_id, actor JSON, actor_ref, session_id, type, target_id, target_title, data JSON, count,
first_at, last_at; indexes `activity_key` for the coalescing lookup and `activity_recent`
(workspace_id, last_at, id) for the newest-first list; rows whose last change is older than
`activityRetentionDays` (default 180) are deleted by `maintenance`, per workspace through
`activity_recent` (the workspaces found by skipping along it); the runtime decides what is written,
see @lydie/runtime "Activity"), `blocks(doc_id, block_id, workspace_id, type, text,
ord)`, `attachment_uploads(id, state, error, attempts, updated_at)`, `doc_conflicts(id, workspace_id,
kind, details, detected_at)`, `device_layouts(id, state, updated_at)`, `document_versions(id,
document_id, ord, meta JSON, markdown)` (migration 12, index (document_id, ord); see "Version
history").

Derived (rebuildable, maintained by triggers on PowerSync's internal tables): `search_map(rowid,
doc_id)`, `search_fts` (FTS5: title, body; `unicode61 remove_diacritics 2`), `doc_keys(doc_id,
workspace_id, key = lower(trim(title)))` for indexed link resolution, `doc_props(id, workspace_id,
parent_id, title, sort_key, props JSONB, created_at, updated_at, created_by, updated_by, deleted_at,
gram_text)` indexed by parent (database views), by (workspace_id, updated_at) (`recent`, no sort)
and, partially, trashed rows by workspace (`unresolvedLinks`); `doc_parent_versions(parent_id,
version)` and `doc_versions(id, version, body)`, change counters per parent and per document (row
and body apart; a delete bumps too, so they only grow). Plus `lydie_meta` (schema_version,
derived_version, derived_for). PowerSync reports no changes for tables that triggers write: a
query that reads one names the tables it is derived from in `tables` (`documents`, and
`document_bodies` for the search tables).

## Search

`queries.search` (and the `Search` port): FTS5 over title and body, every word as a prefix, bm25
with titles weighted 10 (not for a search of one or two letters, see `shortSearch`: titles first, the page
changed last before the others, then pages with it in their text; nothing ranked, no similar titles). A title equal to the query (ASCII case, spaces trimmed; looked up in
`doc_keys`) scores 1e6 lower, so it comes first. When nothing matches, titles sharing at least
`SIMILAR_TITLE` (0.5) of the query's trigrams come back instead (`@lydie/runtime` `trigrams`,
pg_trgm-style), scored `1 - share`, with the title as the snippet. `doc_props.gram_text` holds the
title prepared so `instr()` finds exactly its trigrams; no per-trigram rows are written (a table
of them made every title write about 0.45 ms slower). The memory ports do the same
(`search.test.ts`). Cost at 16k documents: about 1 ms more on a matching query, 8–9 ms for the
fallback.

## Database views

`views.ts` compiles a view to one statement over `doc_props`: a materialised CTE of the filtered rows
(list values exploded through `json_each` when grouping by them) with group keys/ranks and sort keys,
then `GROUP BY` counts and the ordered window in one `UNION ALL`. Groups of pages and people carry
their title or name there too (`gn`, `sgn`), which orders them; names come from `workspace_members`
(`peopleOf`) as a `people` CTE. Rollups a view filters, sorts or
groups by compile too when @lydie/runtime's `rollupPlan` admits them (LYD-486: counting, numeric and
checkbox functions of a stored property or column, earliest/latest of a list or column; groups by
integer and text results only): one correlated subquery per row over the relation's ids joined to the
live documents, in a materialised `ru` CTE joined by id. Relation titles, rollups and formulas are
computed in JS for the window after one batched read per hop of the related rows (`queryRelated`;
rollups of formulas and rollups reach up to three hops, LYD-487). Views that filter, sort or group by a
formula, a rollup `rollupPlan` leaves to JavaScript, or a raw Bases expression run `runView` (JS) over
every row instead (`needsEvaluation`). `fold` is the contract's `foldText` in SQL, from the same table;
link keys and search keep `lower()`. The semantics are @lydie/runtime's `runView`; `database.test.ts`
checks 130 view cases and 517 rollup cases against it (452 of them compiled). Known difference: SQLite
sums fractions with compensation, so a sum or average can differ from JS in the last bit. Bench
(`view sorted + filtered by a sum rollup`): 33 → 10 ms at 5k rows, 43 → 16 ms at 10k.
With `aggregates`, the same statement computes the view's summaries (`config.summaries`, over the
view and per group; `summaryValue` in @lydie/contract defines them), except formulas and rollups, and
earliest/latest of dates holding non-ASCII text, which are left out for the reader to compute.
`liveView` carries them on its meta and group items, so a changed sum emits.
`liveView` resolves `ViewQuery.schemas` with `resolveSchemas`. Created and updated times fall on the days
of `ViewQuery.timeZone` (`dateText` in @lydie/contract; default UTC, in `queryView`/`liveView` the device's):
SQLite adds only fixed offsets, so `instantDay` writes out the zone's changes (`zoneOffsets`). Why a
derived JSONB table: reading `json_extract` through PowerSync's views was 2–3× slower (prototype:
3.8 ms vs 9.8 ms for the same grouped window of 5k rows).

## Reads for screens

```ts
// src/page-reads.ts: `PageReads` of @lydie/contract/screens, answered by this store
pageReads(store: { live, liveView?, query? }, workspaceId): PageReads
  // live(name, ask) → a live query; once(name, ask) → its rows now. `once("access")` for many pages in one
  // go (each item of the trash) is one query (`queries.accessOf(ids)`). "definition" needs liveView and query.
cachedPageReads(store, live: Pick<LiveCache, "get" | "definition">, workspaceId): PageReads
  // the same through a cache: what another screen reads, or read a moment ago, is there at once
// src/live-cache.ts: live queries by what they ask, shared by their readers
createLiveCache(store: { live, liveView }, lingerMs? /* 10 s */): LiveCache
  // { get(query), definition(id), view(params), close() } → LiveEntry { getSnapshot, subscribe }.
  // A query starts when first asked for, without a reader too (a pressed row starts its page's), and
  // closes `lingerMs` after its last reader leaves; a view's window after a second at most.
```

A level's guard (`parentVersions` in `queries.ts`) keeps the parent's own counter apart from the sum of
those below it: added up, a page moved into its sibling can leave the sum as it was.

## Migrations

How PowerSync treats schema changes (docs read 2026-11-12: client schema, local-only usage, raw tables):

- PowerSync tables are views over JSON rows (`ps_data__<t>` synced, `ps_data_local__<t>` local-only),
  rebuilt from `createSchema()` at every open. **Adding or removing a column needs no migration**:
  old rows read `NULL` for a new column; a removed column's value stays in the JSON until that row is
  next written through the view, which drops it.
- **Changing a table between local-only and synced, or removing a local-only table from the schema,
  deletes its data** at the next open. Synced data of a removed synced table moves to `ps_untyped`.
  Declared indexes are created and dropped by PowerSync.
- Raw tables (and our plain tables) are not touched by PowerSync: we create and migrate them.
- Consequence: opening a database written by a newer app with an older schema would drop the newer
  local-only tables. So the version is checked **before** PowerSync opens the file: Node reads
  `lydie_meta.schema_version` with read-only better-sqlite3 (`readSchemaVersion`); the web keeps the
  version in `localStorage` per database file. A newer database raises `StoreVersionError` (code
  `newer_database`, "update Lydie"). `migrate` checks again inside its transaction.

`createStore` runs `migrate(db)` after `db.init()`: every pending migration, then the derived objects,
then `schema_version`, in **one write transaction**; any failure leaves the file as it was. An
up-to-date database is two reads (`readMeta`: the store's tables and triggers, and the recorded
versions); the derived objects are created only when missing or from another version.

The first release (2.0.0-alpha.1) wrote version 10. Migrations 3, 5, 7 and 8 only reshaped data
from before it and are empty steps now; a database without `schema_version` reads as version 0.

Version 14 changes data, in a local workspace only: it makes the links of relations what the rows say
(`repair-links.ts`), and gives rows that share a unique id their own (`repair-unique-ids.ts`), unless a
folder holds the pages: there `repairUniqueIds` of @lydie/runtime does it, so that the files follow. A cloud
workspace is the server's to repair.

Version 15 makes `unique_keys` and `unique_numbers` (`unique-numbers.ts`): the numbers rows have under each
unique id property, kept by triggers on PowerSync's own tables, so whatever writes a row (operations, undo,
sync, repairs) is counted. They are made from the rows, after 14 has repaired those.

Rules for migration authors (`src/migrations.ts`):

1. Append a `Migration` with the next `version` (1, 2, 3, …). Never edit, reorder or remove a released
   one; `migrations.test.ts` checks the numbering.
2. Make it idempotent: `CREATE … IF NOT EXISTS`, guarded `UPDATE … WHERE <old shape>`. A fixture or a
   half-applied database may already contain part of it.
3. Column added to a PowerSync table: no migration, just `createSchema()`. Reading code must accept
   `NULL` for old rows. Rename or reshape: add the new column in `createSchema()`, copy with a data
   migration, keep reading the old one until a later release.
4. Data transforms of synced tables write the internal table (`ctx.internal("links")`, e.g.
   `UPDATE … SET data = json_set(data, …)`), not the view: writing the view would queue the change for
   upload. Local-only tables may be written through the view.
5. Never flip a table between local-only and synced in place; add a new table and copy (plan §1).
6. Derived objects: change `derived.ts` and bump `DERIVED_VERSION`, with a step from the last version where a
   rebuild would keep a large workspace from opening (`upgradeFrom7`); otherwise they are rebuilt from the rows inside
   the migration transaction. Do not migrate them by hand.
7. Test the upgrade in `migrations.test.ts` from the oldest released version ("upgrade a database
   as the first release (version 10) left it"): extend that test, or add a fixture written by a
   released build when a migration needs data the test cannot make.

## Drivers

Node uses `better-sqlite3` 13 in PowerSync's worker threads; it works under Bun 1.4 (the test runner)
and Node 26. Tests run on temp files with the Node driver. The web driver runs in the web app's e2e
suites; `web.test.ts` covers its failure path with PowerSync's Node driver standing in.

### Web driver: OPFS (LYD-279)

- `vfs: "auto"` is PowerSync's SimpleOpfsVFS: two OPFS files, `powersync/<dbFilename>/database` and
  `.../journal` (rollback journal, `journal_mode = TRUNCATE`), held by one worker (nested in a shared
  worker where the browser allows it; otherwise `readwrite-unsafe` handles or close-and-reopen).
  Chromium has no `Worker` inside shared workers (checked in 158), so there every tab runs its own
  database worker with `readwrite-unsafe` handles and the tabs take turns through the Web Lock
  `db-lock-<dbFilename>`. A tab that stops answering while holding it blocks the others (LYD-477;
  the web app offers "Reload Lydie tabs"). The other OPFS VFSs are worse at this (PowerSync #785,
  #1231); IndexedDB (`IDBBatchAtomicVFS`) runs in one shared worker but is slower and would need
  the databases migrated.
- PowerSync 2.7.0 bug: SQLite rolls back an interrupted write (tab or browser killed mid-write, a write
  that failed on a full disk) at the next open, before the connection is in TRUNCATE mode, so it
  deletes the journal; the VFS answers SQLITE_IOERR_DELETE and every open fails with "disk I/O
  error", for good. `src/vite.ts` (`powersyncOpfsFix`) patches the module at build time so the
  delete truncates the journal. It throws when PowerSync's source changes; `vite.test.ts` checks it
  against the installed version. Remove it once PowerSync fixes this upstream.
- Opening an up-to-date database writes nothing (`migrate` writes `schema_version` only when it
  changes), so a full disk still opens; writes then fail.
- A failed open never deletes or rewrites the files: `openWebStore` closes and retries, then throws
  `WebStoreOpenError`; the app offers `readWebDatabaseFiles` (save a copy) before anything else.

`openNodeStore` options:

- `workerUrl?: (url: URL) => URL` rewrites PowerSync's worker URL. `unpackedAsar` is the mapping
  packaged Electron needs.
- `readWorkers?` sets PowerSync's `readWorkerCount`. `transactions.test.ts` uses 1 to behave like the
  browser: every query operation must read inside its own transaction. `DbRead`/`DbTx` carry a
  transaction-bound `search` (`createSearchPort` accepts a transaction).

Upload queue: `createDbPort(db, { uploadQueue })`. Local stores (`mode: "local"`) do not append to
`operation_log` and clear it on open (LYD-169). The history journal is unaffected.

`links.source_property` holds the frontmatter property a link came from (null for body links).
`listTree(ws, { expanded: [] })` returns the top level only (`tree.test.ts`). It has not been checked in a browser.

`outgoingLinks(sourceId)` is available as `store.outgoingLinks`, `queries.outgoingLinks` (live) and
`links.outgoing` on the port. It returns a document's links in one query: body links first, then
property links, each in document order, with `target` resolved to a live document or null.

## Round 6 additions

- **Row templates (LYD-209):** rows whose id is in the database's `config.templateIds` are left out
  of every view, both SQL and JS (`ViewQuery.templateIds`). That covers rows, totals, group counts,
  and summaries and relation pickers, which read views. Templates stay ordinary documents.
  `queries.databaseTemplates(databaseId)` lists them (live) in config order.
- **View SQL:** the materialized `f` holds group keys (`g`, `sg`) and, for scalar sorts, the raw
  value (`s<i>`). Tiers, ranks and sort keys are derived from those while ordering, so each JSON
  value is read once per row. List and checkbox sorts keep `e<i>`/`k<i>`. Constant ordering terms
  are dropped: SQLite reads a bare integer as a column number.
- **Spaces:** `ChildEntry`/`TreeEntry` carry `teamspaceId`/`privateOwnerId` (null locally).
  `queries.children(ws, parentId, { teamspaceId?, privateOwnerId? })` and
  `listTree(ws, { teamspaceId?, privateOwnerId?, expanded? })` filter the listed top level by space
  (`teamspaceId: null` = no teamspace).
- **Schema checks:** `SYNCED_SCHEMA`, `describeSchema(schema)`, `schemaDrift(actual, expected?)` and
  `assertSyncedSchema(schemaOrDescription)` (`schema-description.ts`). A sync peer's client schema
  is tested against these.

## Live queries and writes (round 7)

- `store.live` and `liveView` re-run through `coalesce.ts`: runs never overlap, and changes during a
  run cause one more. An optional window (`watchThrottleMs`, per query `throttleMs`) gives
  leading-plus-trailing coalescing. It defaults to 0, because back-to-back edits must each repaint
  within a frame (benchmark "rename + watched repaint").
- A live database view re-runs on a document change only if the derived `doc_parent_versions`
  counter of its database moved, or the `doc_versions` counter of a page its last run looked for through
  a relation (at any hop, in any collection, found or not: `runViewQuery`'s `related`). SQL that reads
  more pages through a relation adds them in `sqlRelated`. Edits elsewhere (typing in a
  note) no longer re-run every open view. Triggers on the internal documents table bump the
  counter of the old and new parent. A change to databases, properties or views resolves the
  view's definition again and re-runs it only if that definition changed, so editing another
  collection's schema or views leaves it alone (`database.test.ts`, "live views").
- A view read window by window (`src/arranged.ts`, LYD-210): the first read of it is as before; the second arranges all
  of it once (order, groups, summaries), and the ones after read only their own pages, until the change counter
  of the collection or of a page it was read from moves. Whatever a view reads besides its own pages must be in
  `sqlRelated`, or it is stale. Not in a write (what it saw may be rolled back), nor for `now`, ranges and single rows.
- Bulk writes for indexing a folder: `docs.insertMany`, `bodies.putMany`, `links.replaceFromMany`,
  `links.resolveDanglingMany`, `blocks.replaceForMany`, `fileIndex.putMany`/`removeMany` (one or
  two statements each; `bulk.test.ts` checks them against the per-row versions).
- `openWebStore` accepts `CreateStoreOptions`.

## Write path (ports.ts)

- `docs.findAllByLinkKeys(ws, keys)` resolves many link keys in one read per kind of key: ASCII
  keys (and `<key>.md`) in one statement through `doc_keys`; every other key through `search_fts`
  (`title : (...)` with the key's words, which unicode61 folds), a key with no words by scanning
  the workspace. Every candidate is then checked exactly (`linkKey(title)`), since SQLite's
  `lower()` folds ASCII only.
- `docs.trashed(ws, { limit? })`: the trash's top level (newest deletion first, limited) and each
  root's descendant count, in one statement.
- `activity.latest` forces `INDEXED BY activity_key`: without statistics SQLite picks
  `activity_recent` and walks the whole log for a target with no rows yet (every new document).
  `latestMany`, `insertMany` and `updateMany` do the same for all of an operation's events in one
  statement each (`latestMany` returns the newest row of each key that has one, in any order).
- `{ fresh: true }` on `bodies.put`, `links.replaceFrom` and `blocks.replaceFor` (runtime
  `FreshOptions`): the document was created in this transaction, so the update or delete of
  existing rows is skipped and the rows are inserted straight away.
- `oplog.isEmpty()`: whether the upload queue is empty without reading an entry (`@lydie/sync`'s
  connector checks it between batches).

## Live queries: guards

- Every live query of a store listens through one table listener (`changes.ts`), so a commit
  reaches them all in the same task.
- `StoreQuery.tables` declares every table the query reads, by its schema name (`documents`, the
  same in both modes: `changes.ts` maps PowerSync's internal names). SQL that varies with its
  input computes `tables` from the same input. A missing table leaves the query stale without an
  error: `query-tables.test.ts` checks each query in `queries` against the tables SQLite opens for
  it (a query without a case does not compile). Add a case per SQL variant.
- `StoreQuery.guard` is a scalar subquery over the change counters (`doc_versions`,
  `doc_parent_versions`) that moves whenever the query's rows may have. When only `guard.tables`
  changed, the live query reads its guard and re-runs only if the value moved; the guards of
  every query a commit touched are read in one statement. Any other table it reads re-runs it as
  before. The guard is not read before a full run, so the first guarded change after one runs it
  once more.
- Guarded: `getDoc` (the document, and its body when included), `children` (the parent and each
  child, for childCount), `listTree` with `expanded` (the root and the expanded documents),
  `outgoingLinks` (the targets), `backlinks`/`blockBacklinks` (the sources), `myAccess`,
  `databases` (the database documents), `ancestors` (the ids and titles themselves, not counters:
  a move changes which documents are read). Typing in one note re-runs its `getDoc` and the queries
  that read every body (unlinked mentions, search), not every open tab and tree level
  (`live-guards.test.ts`; benchmark "updateBody + … live queries settle").
- A query with a guard must not depend on documents outside it: say why in the guard's comment.

## Version history (`versions.ts`, LYD-328)

- `store.versions` is a `VersionStore` (@lydie/runtime) over `document_versions`: one row per
  version, the `VersionRecord` as JSON (`meta`) and the body as plain text, as bridge-fs's files
  keep them (no compression). The phone app's local workspace passes
  `createSnapshotVersions(store.versions)` to its runtime; folders (the browser's own workspace
  too) keep files beside the folder, and bridge-fs reads these rows when a browser workspace from
  before folders moves into one; hosted workspaces ask the server.
- `save` writes only what changed (typing rewrites the newest version's row alone) and deletes the
  versions no longer listed (pruning is the provider's: newest 50, plus one a day for 30 days).
  Rows keep the order they were first saved in (`ord`); a reordered list renumbers them.
- Each method runs its own transaction: the runtime never calls version history inside its own
  (see @lydie/runtime "Version history"), which in the browser would wait for itself.
- `docs.purge` deletes a purged document's versions in the same transaction.
- Tests: `versions.test.ts` (one read worker, as the browser: list, get, restore and undo finish;
  restart; pruning; purge; row writes), the version part of `parity.test.ts`, migration 12 in
  `migrations.test.ts`.

## Threads

`threads(id, workspace_id, document_id, parent_id, kind, body, quote, quote_prefix, quote_suffix,
resolved_at, resolved_by, session_id, created_at, updated_at, deleted_at, created_by, updated_by)`,
synced (in `SYNCED_TABLES`), indexed by `(document_id, created_at)`. A reply has `parent_id`; the
anchor columns are null for a thread about the page. Migration 10 is an empty step for it.
`threads.test.ts` runs every thread operation on SQLite and on the memory ports and compares.

## Page texts and the inbox

`createPageTexts(db)` → `{ put, remove, indexed, search }`: the words of hosted pages stored only as Yjs
updates, for searching offline. Its two tables are made at first use, so apps that do not call it have none.
`saidTo` and `assignedTo` (`inbox.ts`) are the queries behind the phone's inbox.
