// The seam between the UI and the data layer. UI code (the host and every plugin) talks only to a
// `Backend`; whether the database runs in this thread (web: `@lydie/store/web`) or in another
// process (Electron main, over `@lydie/platform`'s ServiceChannel) is decided once, at the
// composition root. Types only: implementations live in `@lydie/app/backend`.
import type {
  Attachment,
  Backlink,
  ChildEntry,
  Database,
  DatabaseDefinition,
  DatabaseProperty,
  Document,
  DocumentAccess,
  DocumentBody,
  DocumentGrantRow,
  Favorite,
  InputOf,
  OperationId,
  Operations,
  OutgoingLink,
  OutputOf,
  PageStanding,
  PublicAccess,
  PublicPageRow,
  SearchHit,
  TeamspaceMemberRow,
  TeamspaceRow,
  ThreadRow,
  TrashItem,
  TreeEntry,
  UnlinkedMention,
  UnresolvedLink,
  ViewConfigInput,
  ViewGroup,
  ViewRow,
  ViewSummaries,
  ViewType,
  ViewWindowInput,
  WorkspaceMemberRow,
  WorkspaceRow,
} from "@lydie/contract";
import type { ViewItem, ViewParams } from "@lydie/contract/collection";
import type { PageSpace, PathEntry } from "@lydie/contract/screens";

export type OperationOptions = {
  // Undo stack to record on (the active tab's scope, see `historyScope`). Default "default".
  scope?: string;
  // Merge into the previous undo step with the same key if it is recent (typing in a title).
  coalesce?: string;
  // false: journaled but not put on an undo stack (editor body saves).
  history?: boolean;
  // Agent session id.
  sessionId?: string;
  // Undo step label; defaults to the operation summary.
  label?: string;
  // How far a long query has got (workspace.export: entries written of all entries).
  onProgress?: (progress: { done: number; total: number }) => void;
};

type Namespaces = OperationId extends `${infer N}.${string}` ? N : never;

export type OperationFn<K extends OperationId> = (
  input: InputOf<Operations[K]>,
  options?: OperationOptions,
) => Promise<OutputOf<Operations[K]>>;

// `ops.doc.move({ id, parentId }, { scope })`: one function per contract operation (mutations and
// one-shot queries). Mutations commit to the local database before the promise settles, and every
// live query that reads what they changed re-emits within the same frame.
export type BackendOps = {
  readonly [N in Namespaces]: {
    readonly [
      K in OperationId & `${N}.${string}` as K extends `${N}.${infer M}` ? M : never
    ]: OperationFn<K>;
  };
};

// Inside `transaction`, run operations through the `ops` it receives.
export type TransactionOps = BackendOps;

export type DocWithBody = { document: Document; body: DocumentBody | null };

// Every live query the UI can watch, by name. Params are plain JSON so they cross processes.
export type LiveQueries = {
  // One level of the tree (with childCount). Watch one per expanded folder, never the full tree.
  // Hosted: `teamspaceId` / `privateOwnerId` keep one space's pages (`teamspaceId: null` = pages in
  // no teamspace, i.e. private sections).
  "doc.children": {
    params: {
      workspaceId: string;
      parentId: string | null;
      includeDeleted?: boolean;
      teamspaceId?: string | null;
      privateOwnerId?: string;
    };
    row: ChildEntry;
  };
  // Depth-first tree; with `expanded`, only those folders are descended into.
  "doc.tree": {
    params: {
      workspaceId: string;
      rootId?: string;
      includeDeleted?: boolean;
      expanded?: readonly string[];
      teamspaceId?: string | null;
      privateOwnerId?: string;
    };
    row: TreeEntry;
  };
  // Zero or one row.
  "doc.get": { params: { id: string; includeBody?: boolean }; row: DocWithBody };
  // The first pages of a level, of one section of a hosted workspace where `space` says it.
  "doc.firstChildren": {
    params: { workspaceId: string; parentId: string | null; limit: number; space?: PageSpace };
    row: ChildEntry;
  };
  // Those that are here, trashed ones too, in no order.
  "doc.byId": { params: { ids: readonly string[] }; row: Document };
  // Each page and those above it, from the page up.
  "doc.paths": { params: { ids: readonly string[] }; row: PathEntry & { up: number } };
  // The pages above a document, from the top down to its parent (trashed ones included), as far up
  // as this device has them.
  "doc.ancestors": { params: { id: string }; row: Pick<Document, "id" | "title"> };
  // Live documents, most recently changed first (default 20). Hosted: live edits by others reach
  // `updatedAt` only when the row itself changes.
  "doc.recent": { params: { workspaceId: string; limit?: number }; row: Document };
  "doc.search": { params: { workspaceId: string; text: string; limit?: number }; row: SearchHit };
  // The pages doc.deletePropertyValue would change (outside collections that own the key).
  "doc.withValue": { params: { workspaceId: string; key: string; value: string }; row: Document };
  // `limit`: of the pages that link there, by title. Default: all.
  "doc.backlinks": { params: { id: string; limit?: number }; row: Backlink };
  // The links in one document as written, each with the live document it resolves to (or null).
  "doc.links": { params: { id: string }; row: OutgoingLink };
  "doc.blockBacklinks": { params: { id: string; blockId: string }; row: Backlink };
  "doc.unresolvedLinks": { params: { workspaceId: string }; row: UnresolvedLink };
  "doc.unlinkedMentions": {
    params: { workspaceId: string; targetId: string; phrases: readonly string[]; limit?: number };
    row: UnlinkedMention;
  };
  "trash.list": { params: { workspaceId: string; limit?: number }; row: TrashItem };
  "attachment.list": {
    params: { workspaceId: string; documentId?: string; includeDeleted?: boolean };
    row: Attachment;
  };
  // A document's threads and replies as stored (resolved ones included, deleted ones not), oldest
  // first: build `Thread`s with `assembleThreads`.
  "thread.list": { params: { documentId: string }; row: ThreadRow };
  // The person's favorites, in the order added (trashed documents included). Synced in a hosted
  // workspace; this device's elsewhere.
  "favorite.list": { params: { workspaceId: string }; row: Favorite };
  // Zero or one row: the database's settings, live properties and views, in order (none when the
  // document is not a live database).
  "database.get": { params: { id: string }; row: DatabaseDefinition };
  "database.list": { params: { workspaceId: string }; row: DatabaseSummaryRow };
  // A database's live properties, also when the database itself is not visible (a guest who was
  // shared one row receives its property definitions only; LYD-247).
  "database.properties": { params: { databaseId: string }; row: DatabaseProperty };
  // A database's page templates (`config.templateIds`), in that order, live ones only.
  "database.templates": { params: { databaseId: string }; row: Document };
  // One window of a view: its rows in order, then every group header, then one meta item.
  "database.view": { params: DatabaseViewParams; row: DatabaseViewItem };
  // Zero or one row: the workspace's name, picture and address as they are now, in every kind of
  // workspace.
  "workspace.get": { params: { workspaceId: string }; row: WorkspaceRow };
  // Hosted workspaces only (empty in local mode): the people person properties can name.
  "workspace.members": { params: { workspaceId: string }; row: WorkspaceMemberRow };
  // Hosted only (empty in local mode): teamspaces the user can see, a teamspace's members, the
  // user's access to a document (zero or one row) and a document's own grants.
  "workspace.teamspaces": { params: { workspaceId: string }; row: TeamspaceRow };
  "teamspace.members": { params: { teamspaceId: string }; row: TeamspaceMemberRow };
  // One person's teamspace memberships in a workspace: which teamspaces they are in.
  "teamspace.memberships": {
    params: { workspaceId: string; userId: string };
    row: TeamspaceMemberRow;
  };
  "doc.access": { params: { id: string }; row: DocumentAccess };
  // The same for many pages at once, in no order; none for a page that is not here.
  "doc.accessOf": { params: { ids: readonly string[] }; row: DocumentAccess };
  "doc.grants": { params: { id: string }; row: DocumentGrantRow };
  // Hosted only (empty in local mode): pages on the web through a public link. Pages with live
  // links of their own, and zero or one row for why a page is public (its own link or one on a
  // page above that includes subpages). Only links on pages the user can see are known.
  "workspace.publicPages": { params: { workspaceId: string }; row: PublicPageRow };
  "doc.publicAccess": { params: { id: string }; row: PublicAccess };
};

// Databases (shapes of @lydie/store's view queries)

export type DatabaseSummaryRow = Database &
  Required<PageStanding> & { title: string; parentId: string | null };

// Without `me`: the backend fills in its own user (`BackendInfo.userId`).
export type DatabaseViewParams = Omit<ViewParams, "me">;
export type DatabaseViewItem = ViewItem;

export type LiveQueryName = keyof LiveQueries;
export type LiveParams<N extends LiveQueryName> = LiveQueries[N]["params"];
export type LiveRow<N extends LiveQueryName> = LiveQueries[N]["row"];

// What a live query holds. `data` keeps the same array while nothing changed, and unchanged rows
// keep their object identity across emissions (wrap row components in `memo`).
export type LiveState<T> = {
  data: readonly T[];
  isLoading: boolean;
  error: Error | undefined;
};

// Fits `useSyncExternalStore(handle.subscribe, handle.getSnapshot)`. The query runs while it has
// subscribers (and lingers briefly after the last one leaves, so remounts are instant). Calling
// `live` twice with equal params returns the same handle while it is alive.
export type LiveHandle<T> = {
  readonly key: string;
  getSnapshot: () => LiveState<T>;
  subscribe: (listener: () => void) => () => void;
};

// History (the operation undo stack; editor text keeps its own)

export type HistoryState = {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
};

export type BackendHistory = {
  // Resolve false when there was nothing to undo; reject with a LydieError "conflict" when the step
  // no longer applies (it is dropped).
  undo(scope?: string): Promise<boolean>;
  redo(scope?: string): Promise<boolean>;
  canUndo(scope?: string): boolean;
  canRedo(scope?: string): boolean;
  // Stable object per state (for useSyncExternalStore). Synchronous on every backend.
  state(scope?: string): HistoryState;
  // Called with the scope whose stacks changed.
  subscribe(listener: (scope: string) => void): () => void;
};

export type SyncState =
  | "local-only"
  // Hosted window whose session ended: edits keep queueing locally until the user signs in.
  | "signed-out"
  // The server refused the session's token: sign in again to send queued edits.
  | "auth-expired"
  | "offline"
  | "connecting"
  | "syncing"
  | "synced"
  | "error";

// A change the server refused; it stays applied locally until dismissed (or undone).
export type RejectedChange = {
  operationId: string;
  operation: string;
  reason: { code: string; message: string };
  rejectedAt: string;
  // Of the page it was about, before the change. Null: that page no longer exists. Absent: not known.
  pageTitle?: string | null | undefined;
};

export type BackendStatus = {
  sync: SyncState;
  pendingOperations: number;
  pendingUploads: number;
  conflicts: number;
  lastSyncedAt: string | null;
  error: string | null;
  // Hosted mode only.
  rejected?: readonly RejectedChange[];
  // Hosted mode only: this window's first download from the server is still on its way, so an
  // empty workspace or tree may just not have arrived yet (show a placeholder, not "empty").
  awaitingFirstSync?: boolean;
  // A folder workspace only: pages whose files the folder does not take (read-only, held by another
  // program, its disk full or gone), and why. The database has them, and they are written when it
  // does.
  unsaved?: { documentIds: readonly string[]; reason: string };
};

export type AddAttachmentInput = {
  workspaceId: string;
  documentId?: string | null;
  filename: string;
  contentType: string;
  data: Uint8Array;
};

export type BackendAttachments = {
  add(input: AddAttachmentInput, options?: OperationOptions): Promise<Attachment>;
  // A URL the renderer can put in `src` (an object URL on the web), or null when the bytes are not
  // on this device. Callers own object URLs: revoke them with `URL.revokeObjectURL` when done.
  url(attachmentId: string): Promise<string | null>;
  // The bytes when they are on this device, else null (then `url` gives the server's link). For
  // viewers that read the file themselves (PDFs): a page may not fetch `blob:` URLs under the CSP.
  read?(attachmentId: string): Promise<Uint8Array | null>;
  // Cloud workspaces: where to load a remote (https) image from content, a URL on the server's
  // image proxy, so the viewer's browser never contacts the image's host; null when it cannot be
  // shown. Absent (local workspaces): remote images load as they are. Use `loadImageUrl` or
  // `useImageUrl` rather than calling it.
  remoteImageUrl?(url: string): Promise<string | null>;
};

// Layout persistence (the reducer runs in the renderer; only load/save cross processes)

export type BackendLayouts = {
  load(id: string): Promise<unknown>;
  save(id: string, layout: unknown): Promise<void>;
};

// Open documents (a folder vault: the file bridge's editing sessions)

// Both versions of a file were kept: the editor's went to `conflictPath` (document `conflictId`).
export type FileConflictInfo = {
  // The document (also the conflict flag's id).
  id: string;
  path: string;
  conflictPath: string;
  conflictId: string | null;
  at: string;
};

export type DocumentSessionEvent =
  // ProseMirror replace steps (`{ from, to, slice }`), relative to the document as last sent with
  // `update` (or as opened) with earlier steps applied: map them through local edits since.
  | {
      type: "steps";
      steps: readonly unknown[];
      source: string;
      // Numbers the session's steps events (1, 2, …); send it back with `update`/`save` once applied.
      version?: number;
      // The `seq` of the update the steps were computed against (null: the document as opened): map
      // them through local edits made since that update, which may be older than the last sent.
      basedOn?: number | null;
    }
  | { type: "conflict"; conflict: FileConflictInfo }
  | { type: "closed"; reason: "deleted" };

// `update` and `save` may send a block patch in place of the whole document (@lydie/bridge-fs's
// `DocumentPatch`: `{ type: "patch", base, from, to, content, count }`): the document sent with
// update or save `base`, its top-level blocks `from` to `to` (exclusive) replaced by `content`
// (ProseMirror JSON), `count` blocks in all; nothing changed since `base` is an empty patch
// (`from === to`). Main applies one only while its copy is exactly that document (no steps sent
// since): otherwise the update is dropped and the save answers `stale`; send the whole document.
export type DocumentSession = {
  // The file's text (with frontmatter) to load with `app.editor.fromMarkdown`.
  readonly source: string;
  // The editor's document (ProseMirror JSON, or a patch of the last one sent) while it has
  // unsaved edits, so changes made on disk merge with them.
  // Returns the update's `seq` (increasing per session; steps events name it in `basedOn`).
  update(doc: unknown): number;
  // Splice-saves the editor's document (ProseMirror JSON, or a patch) to the file (not on the
  // undo stack); always with one: when main has it already, an empty patch. `stale`: steps the
  // editor has not applied yet were pending, or main could not apply the patch, and nothing was
  // written: apply the steps (or send the whole document), then save again.
  save(doc: unknown): Promise<{ changed: boolean; stale?: boolean; seq: number }>;
  subscribe(listener: (event: DocumentSessionEvent) => void): () => void;
  close(): void;
};

export type BackendDocuments = {
  // Rejects when the document has no file (or the window has no folder): edit through
  // `doc.updateBody` then.
  open(id: string): Promise<DocumentSession>;
  conflicts(): Promise<FileConflictInfo[]>;
  // The user dealt with a conflict: clear its flag.
  resolveConflict(id: string): Promise<void>;
};

// What cannot change while the window is open. What can (the workspace's name, picture and
// address) is the `workspace.get` row: `useWorkspaceDetails`.
export type BackendInfo = {
  // "local": local-only database (browser-private or a folder); "synced": attached to the cloud.
  mode: "local" | "synced";
  workspaceId: string;
  // Who this window's operations run as, and who "me" is in filters: `LOCAL_USER_ID` outside the cloud.
  userId: string;
  // false when the database only lives in memory (no OPFS); the UI must say so.
  persistent: boolean;
  // In memory on purpose (the marketing site's try-out), whose window says so itself.
  ephemeral?: boolean;
  // The Getting started page created when this workspace was first opened, for the window to open.
  welcomeDocId?: string | null;
};

export type Backend = {
  readonly info: BackendInfo;
  readonly ops: BackendOps;
  // An id for something about to be created (`doc.create`'s `id`), known before the write
  // commits, so the page can start opening in the frame its row paints (`createAndOpen`).
  newId(): string;
  execute<K extends OperationId>(
    id: K,
    input: InputOf<Operations[K]>,
    options?: OperationOptions,
  ): Promise<OutputOf<Operations[K]>>;
  // Several operations as one database transaction and one undo step.
  transaction<T>(
    label: string,
    fn: (ops: TransactionOps) => Promise<T>,
    options?: OperationOptions,
  ): Promise<T>;
  live<N extends LiveQueryName>(name: N, params: LiveParams<N>): LiveHandle<LiveRow<N>>;
  // The same queries, run once (autocomplete, pickers). Prefer these over query operations from
  // the UI: they read the local database directly.
  query<N extends LiveQueryName>(name: N, params: LiveParams<N>): Promise<readonly LiveRow<N>[]>;
  readonly history: BackendHistory;
  readonly status: {
    get: () => BackendStatus;
    subscribe: (listener: () => void) => () => void;
    // Hosted mode only: forget rejected changes (all of them without ids).
    dismissRejected?: (operationIds?: readonly string[]) => void;
  };
  readonly attachments: BackendAttachments;
  readonly layouts: BackendLayouts;
  // Folder vaults in Electron only: edit through the file bridge, so changes made on disk merge
  // into an open editor live. Absent elsewhere.
  readonly documents?: BackendDocuments;
  // How many running live queries have no first result yet. The host shows a window once its
  // first screen has none.
  pendingReads?(): number;
  close(): Promise<void>;
};
