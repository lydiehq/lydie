// Driver-neutral entry. Open a database with `@lydie/store/node` or `@lydie/store/web`.
export { createSchema, PLAIN_TABLES, SYNCED_TABLES } from "./schema.ts";
export {
  assertSyncedSchema,
  describeSchema,
  schemaDrift,
  SYNCED_SCHEMA,
} from "./schema-description.ts";
export type { ColumnType, SchemaDescription, SchemaDrift } from "./schema-description.ts";
export type { AppSchema, StoreMode } from "./schema.ts";
export { createStore } from "./store.ts";
export type {
  AttachmentUpload,
  CreateStoreOptions,
  DocConflict,
  FileIndexEntry,
  LiveQuery,
  LiveState,
  Store,
  UploadState,
  WatchOptions,
} from "./store.ts";
export type { StoreStatus, SyncState } from "./status.ts";
export { syncStateOf } from "./status.ts";
export {
  attachments,
  backlinks,
  blockBacklinks,
  children,
  database,
  databaseProperties,
  databases,
  databaseTemplates,
  databaseViews,
  getDoc,
  grants,
  myAccess,
  outgoingLinks,
  teamspaceMembers,
  teamspaceMemberships,
  teamspaces,
  workspaceMembers,
  listTree,
  queries,
  recent,
  search,
  toFtsQuery,
  toMentionQuery,
  unlinkedMentions,
  unresolvedLinks,
} from "./queries.ts";
export type {
  DatabaseSummary,
  Guard,
  PathEntry,
  Space,
  PendingOperation,
  StoreQuery,
  TreeOptions,
} from "./queries.ts";
export { assignedTo, saidTo } from "./inbox.ts";
export type { AssignedToMe, SaidToMe } from "./inbox.ts";
export { createPageTexts } from "./page-texts.ts";
export type { PageTexts } from "./page-texts.ts";
export type { DocWithBody, PageCopy } from "./rows.ts";
export { DERIVED_TABLES } from "./derived.ts";
export {
  MIGRATIONS,
  SCHEMA_VERSION,
  StoreVersionError,
  assertOpenable,
  migrate,
} from "./migrations.ts";
export type { Migration, MigrationContext } from "./migrations.ts";
export { createDbPort, createSearchPort } from "./ports.ts";
export type { DbPortOptions } from "./ports.ts";
export { createViews, localToday, rowKey } from "./live-view.ts";
export type { LiveView } from "./live-view.ts";
export type { ViewItem, ViewParams } from "@lydie/contract/collection";
export { liveDefinition, queryDefinition } from "./live-definition.ts";
export { createLiveCache } from "./live-cache.ts";
export type { LiveCache, LiveEntry } from "./live-cache.ts";
export { cachedPageReads, pageReads } from "./page-reads.ts";
export { compileView, runViewQuery } from "./views.ts";
export { createVersionStore } from "./versions.ts";
export { createYjsStore, fromBase64, toBase64 } from "./yjs.ts";
export type { YjsStore } from "./yjs.ts";
export type { CompiledView } from "./views.ts";
