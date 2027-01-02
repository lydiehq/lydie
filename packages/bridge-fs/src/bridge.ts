// The file bridge: keeps the database an index of a folder of Markdown files, and the folder in step
// with operations. The folder is the source of truth (plan §1): everything the bridge puts in the
// database can be rebuilt from the folder and `.lydie/`.
//
//   open    start watching, then index(): scan, compare with file_index (mtime+size, then hash),
//           read what changed, write the database directly in a few transactions (indexing is not
//           an operation).
//   watch   syncPaths(): rescan what the watcher reported, pair deletes with creates (renames),
//           apply the difference as operations by the `system:file-bridge` actor (journaled, so
//           agent-session undo sees them, but never on an undo stack).
//   write   handleEvents(): for every document an operation touched, make the file match the
//           database (create, write, rename/move with link rewriting, trash, restore, purge).
//   merge   open documents (S2): external edits are reconciled with the editor's state.
import { fromFileValue, isLydieError, isUuid, ownValue, toFileValue } from "@lydie/contract";
import type {
  Actor,
  Attachment,
  BaseDefinition,
  DatabaseDefinition,
  DatabaseProperty,
  DefinitionInput,
  Document,
  DocumentBody,
  LydieEvent,
  OperationId,
  Properties,
  PropertyInput,
  ViewInput,
} from "@lydie/contract";
import { fromBase, frontmatterBlock, toBase } from "@lydie/contract/files";
import { merge3, parse, reconcile, rewriteLinks, save } from "@lydie/markdown";
import type { DocInput, ParseResult, ReplaceStepJSON, TextConflict } from "@lydie/markdown";
import {
  bodyVersion,
  linkKey,
  propertyLinks,
  reconcileTwoWay,
  relationKeysOf,
  resolveLink,
  scheduleBlobCollection,
  targetKey,
  uuid,
} from "@lydie/runtime";
import type { BlobEntry, DbRead, Extracted, ExtractedLink, LinkRow, Runtime } from "@lydie/runtime";
import type { DocWithBody, FileIndexEntry, Store } from "@lydie/store";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

import { dominantEol, extractBody, fitBody, mergeFrontmatter, readContent } from "./content.ts";
import type { FileContent, StartExtractPool } from "./content.ts";
import {
  BASE_EXT,
  baseDefinitionOf,
  baseFileFor,
  baseIdOf,
  baseTargetOf,
  obsidianTypes,
  sameDefinition,
} from "./databases.ts";
import { exists, isAsSeen, isDirectory, readFileState, writeIfUnchanged } from "./files.ts";
import type { FileRead, VaultFiles } from "./files.ts";
import { hashOf } from "./hash.ts";
import { assignId, defaultId, deriveId } from "./ids.ts";
import { mergeDefinitions } from "./merge-definition.ts";
import { VaultMeta } from "./meta.ts";
import type { AttachmentRecord } from "./meta.ts";
import {
  baseName,
  compareNames,
  fileNameFor,
  filePath,
  globMatcher,
  isHiddenName,
  isPlainRelativePath,
  isTrashKey,
  isUnder,
  joinKey,
  MD,
  META_DIR,
  parentKey,
  rebase,
  relativeKey,
  titleOf,
  TRASH_DIR,
  uniqueName,
} from "./paths.ts";
import type {
  AttachedPeer,
  Landed,
  PeerDocument,
  PeerFolder,
  PeerHooks,
  PeerRead,
  PeerResult,
} from "./peer.ts";
import { mapLimit, SerialQueue } from "./queue.ts";
import { scan, unchanged } from "./scan.ts";
import type { DiskEntry } from "./scan.ts";
import type { ExternalChange, FileConflict, IndexReport, VaultStatus } from "./service.ts";
import type { LinkFormat } from "./settings.ts";
import { similarNotes } from "./similar.ts";
import { FOLDER_GONE, whyUnsaved } from "./unsaved.ts";
import type { Unsaved } from "./unsaved.ts";
import {
  isVaultFile,
  listVaultFiles,
  vaultFileId,
  vaultFileNames,
  vaultFileType,
} from "./vault-files.ts";
import type { VaultFile } from "./vault-files.ts";
import { watchFolder } from "./watch.ts";
import type { FolderWatcher, WatchBatch, WatchOptions } from "./watch.ts";

export type {
  ExternalChange,
  FileConflict,
  IndexReport,
  VaultState,
  VaultStatus,
} from "./service.ts";

export const BRIDGE_ACTOR: Actor = { type: "system", id: "file-bridge" };
const BRIDGE_REF = "system:file-bridge";

// Bumped when what the bridge extracts from a file changes: rows indexed by another version are
// re-read on the next open even if the file did not change (LYD-168).
const INDEX_VERSION = "b4";

type Entry = {
  id: string;
  key: string;
  file: boolean;
  dir: boolean;
  // sha256 of the file as last agreed (written, or applied to the database); "" without a file.
  hash: string;
  // sha256 last seen on disk, even when it was not applied yet (rename pairing). In memory only.
  seen?: string;
  // The id came from the file's `id:` frontmatter.
  fmId: boolean;
  mtime: number;
  size: number;
  // The file's identity on disk where the port has one (`VaultStat.id`): a file another program
  // edited and moved before the bridge saw either is still this document.
  fileId?: string;
  // Last agreed file text: the base for three-way merges.
  lca: string | null;
  // A sync peer's text the file held while the database was still at `lca`. In memory only.
  ahead?: string;
  trashed: boolean;
  // Indexed by another INDEX_VERSION: re-read even if unchanged.
  stale?: boolean;
};

type Read = {
  text: string;
  hash: string;
  content: FileContent;
  mtime: number;
  size: number;
  fileId?: string;
};

type Observed = DiskEntry & { read?: Read | null };

type Plan = {
  same: { entry: Entry; obs: Observed; changed: boolean }[];
  moved: { entry: Entry; obs: Observed; changed: boolean }[];
  created: { obs: Observed; id: string; fmId: boolean }[];
  removed: Entry[];
};

// Who holds an open document and receives external changes (S2). The editor applies `steps` to
// its document in order (`tr.replace(from, to, Slice.fromJSON(schema, slice))`).
export type DocumentHandle = {
  // The editor's current document (ProseMirror JSON or node in the Lydie schema).
  getDoc(): DocInput | Promise<DocInput>;
  applySteps(steps: ReplaceStepJSON[], info: { source: string }): void | Promise<void>;
  onConflict?(conflict: FileConflict): void;
  // The file was deleted or the document purged.
  onClosed?(reason: "deleted"): void;
};

export type OpenDocument = {
  // The file text the editor should load (`parse(source)`); "" for a folder without a note.
  readonly source: string;
  // Splice-saves the editor's document onto the last agreed text and writes it (doc.updateBody).
  save(doc: DocInput): Promise<{ changed: boolean; verified: boolean }>;
  close(): void;
};

export type BridgeOptions = {
  // Where the folder is, for status and messages (`VaultStatus.folder`).
  root: string;
  // Every access to the folder goes through this (see files.ts).
  files: VaultFiles;
  workspaceId: string;
  store: Store;
  attachmentsFolder: string;
  // The folder's settings that are not at their default, for exports.
  settings?: () => Record<string, unknown>;
  exclude?: readonly string[];
  // How new links are written (folder setting `linkFormat`, default "wiki"). Relation and file
  // values in frontmatter stay `[[wikilinks]]` either way: Obsidian resolves only those there.
  linkFormat?: LinkFormat;
  // A sync peer will be attached: what moved while the folder was closed is found as one needs it.
  hasPeer?: boolean;
  watch?: WatchOptions;
  // The actor that editor saves run as.
  actor: Actor;
  onError?: (error: unknown) => void;
  // Extracts many bodies off this thread while indexing (`extract-pool.ts`). Without it, here.
  extractPool?: StartExtractPool;
  // How long after a write the folder refused it is tried again; doubles up to a minute. Default 5 s.
  retryMs?: number;
};

// `base`: the last agreed text of an open document; `parsed`: its parse once known, the original
// of the next save (parsing a large note is most of a save's cost). `ended`: closed, or its
// document went away; it saves nothing more.
type Session = {
  id: string;
  handle: DocumentHandle;
  base: string;
  parsed: ParseResult | null;
  ended: boolean;
};

// Operations whose files are written together (see handleEvents). `ids` has each operation's
// documents, repeats included: one `pending` count each (`bases`: its databases, `pendingBases`).
type WriteBatch = { events: LydieEvent[]; ids: string[]; bases: string[]; done: Promise<void> };

// A document and its body (null: none; undefined: not read).
type Row = { document: Document; body?: DocumentBody | null };

// A document whose files are in place, waiting for its content (`writeContents`).
// `tidies`: no operation asks for this write, so a file that is gone is not made again.
type Placed = { entry: Entry; created: boolean; isDatabase: boolean; tidies?: boolean };

// A written file and what went into it. `from`: the database state it was written from.
type Written = {
  entry: Entry;
  source: string;
  final: string;
  conflicts: TextConflict[] | null;
  external: boolean;
  from: { body: string | null | undefined; parentId: string | null; properties: Properties };
  emptyBody: boolean;
};

type Exec = (id: OperationId, input: Record<string, unknown>) => Promise<unknown>;

// Thrown to roll back a transaction of `unlessPending`.
const PENDING = new Error("An operation's change is not written yet");

export const NOT_INDEXED: IndexReport = {
  ms: 0,
  documents: 0,
  read: 0,
  created: 0,
  updated: 0,
  moved: 0,
  removed: 0,
};

// Thrown to leave an index that nobody waits for any more (`stopIndexing`).
const STOPPED = new Error("Closed while indexing");

const RETRY_MS = 5000;
const RETRY_MAX_MS = 60_000;

// After INDEX_VERSION in a file index row: the database is ahead of the folder. An older version of
// Lydie reads the file again, as it does for any other version.
const AHEAD = "!";
// The path of a row for a document that has no file yet.
const NO_FILE = "?/";

// Files written at once by an operation that touches many documents (database rows).
const WRITE_CONCURRENCY = 8;

// Chunks of the index (500 files) extracted ahead of the one being written.
const EXTRACT_AHEAD = 3;

// What a system leaves in an empty folder (a mount point without its disk).
const SYSTEM_NAMES = new Set([".DS_Store", ".localized", "Thumbs.db", "desktop.ini"]);

// Scans of the whole folder for a file that is missing while files keep moving.
const MAX_SCANS = 10;

// Files of the vault hashed before their attachment rows are written.
const FILES_AT_ONCE = 50;

export class Bridge {
  readonly root: string;
  readonly workspaceId: string;
  private readonly files: VaultFiles;
  private readonly store: Store;
  private runtime!: Runtime;
  private readonly queue = new SerialQueue();
  private readonly entries = new Map<string, Entry>();
  private readonly byKey = new Map<string, string>();
  // Ids by lower-case file name (`[[Title]]` links); may hold ids whose entry moved on.
  private readonly byName = new Map<string, Set<string>>();
  private meta!: VaultMeta;
  private loaded = false;
  private indexed = false;
  private excluded: (key: string) => boolean;
  // `excluded` without the attachments folder.
  private skipped: (path: string) => boolean;
  private attachmentsFolder: string;
  private _linkFormat: LinkFormat;
  private watcher: FolderWatcher | null = null;
  // What the watcher reported and the queue has not come to yet.
  private reported: WatchBatch | null = null;
  // Open documents by document id: several windows can have one open.
  private readonly sessions = new Map<string, Set<Session>>();
  // Bytes no attachment uses any more, by SHA-256: their file in the vault and when they were
  // released. The blob collector deletes them (Blob.list/delete); a new attachment with the same
  // bytes takes the file back (placeAttachment). In memory only: after a restart such a file stays
  // in the attachments folder as an ordinary file.
  private readonly purgedBytes = new Map<string, { path: string; at: number }>();
  private blobCollection: { stop(): Promise<void> } | null = null;
  // Files of the vault that Lydie did not add, by attachment id. Their rows are the database's
  // only: `.lydie/attachments.json` has just the files Lydie added or changed.
  private readonly found = new Map<string, { path: string; sha256: string }>();
  private finding: Promise<void> | null = null;
  private findAgain = false;
  // Settles once the files the database already knew are in `found`.
  private readonly foundKnown = signal();
  // Properties of each live database (id = its document), for typing row values and rollups.
  private readonly schemas = new Map<string, DatabaseProperty[]>();
  // Databases whose .base file must be (re)written, with the file name it had before a move.
  private readonly baseDirty = new Map<string, string | undefined>();
  // Databases whose .base file is not `<Folder>/<Folder>.base` but one found elsewhere whose
  // filter names the folder: it is read and written where it is. Found again on every open.
  private readonly basePaths = new Map<string, string>();
  // The .base files at the top of the vault, as the last scan of the whole folder found them.
  private rootBases: string[] = [];
  // `lydie.id`s whose relations are being followed (`retargetTo`), so two databases that relate to
  // each other are read again once.
  private readonly retargeting = new Set<string>();
  // `lydie.id` → document id for database files read this session that named another id than their
  // folder's, since writing the file back replaces it.
  private readonly baseAliases = new Map<string, string>();
  // Each database's .base file as last read or written, with its definition then: the same file
  // with another definition is one an operation is about to write.
  private readonly agreedBases = new Map<string, { text: string; definition: string }>();
  private types: Record<string, string> = {};
  // Documents with committed operations whose files are not written yet (count per document).
  private readonly pending = new Map<string, number>();
  // The same for databases' .base files (`database.changed`).
  private readonly pendingBases = new Map<string, number>();
  // Documents whose files could not be written (the write failed): still ahead of the folder, so
  // disk never overwrites them, and written again with the next batch.
  // With why. Marked in the file index too (`AHEAD`), so a restart does not take the folder's older
  // text for a change.
  private readonly unwritten = new Map<string, string>();
  // The same for the write that is running: `unwritten` holds its documents until it is done.
  private failed: Map<string, string> | null = null;
  // Documents marked in the file index.
  private readonly marked = new Set<string>();
  private retry: { timer: ReturnType<typeof setTimeout> | null; after: number };
  private _unsaved: Unsaved | null = null;
  private readonly unsavedListeners = new Set<() => void>();
  // Operations' writes waiting for the queue; later operations join them.
  private waiting: WriteBatch | null = null;
  // The `pending` counts of the batch being written: what goes beyond them committed after it.
  private writing: Map<string, number> | null = null;
  private readonly unpersisted = new Set<Entry>();
  // Counts syncPaths runs: what was read before one may be out of date.
  private rescans = 0;
  // Rows whose relation or file values still hold links to nothing (`[[…]]` as written), by the
  // lower-case file name each names ("": check whatever arrives). Kept from every operation's
  // events; null until a rescan first needs it, then built from the rows (see resolveRowLinks).
  private rowLinks: { byName: Map<string, Set<string>>; ofRow: Map<string, string[]> } | null =
    null;
  // Rows the bridge's own operations changed, with their properties as last changed: the file of a
  // row whose two-way relation the runtime updated must be written (the bridge writes no file for
  // its own operations). Rows whose file was just applied are taken out again.
  private readonly synced = new Map<string, Properties>();
  // Rows the bridge had to write whose file another program had just moved or deleted: written by
  // the next flush that finds them where they are now.
  private readonly missing = new Set<string>();
  // Two-way relation values read from files edited elsewhere in this rescan (rows whose values
  // changed): when several rows changed, links either end lists are kept (unionEdits).
  private readonly relationEdits = new Map<string, Properties>();
  private readonly statusListeners = new Set<(status: VaultStatus) => void>();
  private readonly changeListeners = new Set<(change: ExternalChange) => void>();
  private readonly conflictListeners = new Set<(conflict: FileConflict) => void>();
  private syncPeer: PeerHooks | null = null;
  private readonly onError: (error: unknown) => void;
  private closed = false;
  private readonly stopping = signal();
  private stopped = false;
  private _status: VaultStatus;

  constructor(private readonly options: BridgeOptions) {
    this.retry = { timer: null, after: options.retryMs ?? RETRY_MS };
    this.root = options.root;
    this.files = options.files;
    this.workspaceId = options.workspaceId;
    this.store = options.store;
    this.attachmentsFolder = options.attachmentsFolder;
    this._linkFormat = options.linkFormat ?? "wiki";
    this.excluded = exclusions(options.attachmentsFolder, options.exclude ?? []);
    this.skipped = globMatcher(options.exclude ?? []);
    this.onError = options.onError ?? ((error) => console.error("[bridge-fs]", error));
    this._status = {
      state: "opening",
      folder: this.root,
      workspaceId: this.workspaceId,
      indexed: 0,
      total: 0,
      documents: 0,
      watching: false,
      lastIndex: null,
      error: null,
    };
  }

  // The runtime is created with this bridge as its events port, hence the two steps.
  attach(runtime: Runtime): void {
    this.runtime = runtime;
  }

  // ---- Status and listeners

  get status(): VaultStatus {
    return this._status;
  }

  private setStatus(patch: Partial<VaultStatus>): void {
    this._status = { ...this._status, ...patch };
    for (const listener of this.statusListeners) listener(this._status);
  }

  onStatus(listener: (status: VaultStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onExternalChange(listener: (change: ExternalChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  onConflict(listener: (conflict: FileConflict) => void): () => void {
    this.conflictListeners.add(listener);
    return () => this.conflictListeners.delete(listener);
  }

  private get hasPeer(): boolean {
    return this.syncPeer !== null || this.options.hasPeer === true;
  }

  private settled(ids: readonly string[]): void {
    if (ids.length) this.syncPeer?.onSettled(ids);
  }

  // Resolves when queued work and pending watcher batches are done (tests, CLI exit).
  async idle(): Promise<void> {
    for (let i = 0; i < 100; i++) {
      await this.queue.idle();
      await this.finding;
      if (!this.watcher?.pending()) {
        await this.queue.idle();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  // Path of a document's file (or folder, for a folder without a note), relative to the vault.
  pathOf(id: string): string | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    return entry.file ? filePath(entry.key) : `${entry.key}/`;
  }

  idOf(path: string): string | null {
    const key = path.replace(/\/+$/, "").replace(/\.md$/, "");
    return this.byKey.get(key) ?? null;
  }

  // ---- Entries

  // A file's text, or null when it cannot be read.
  private readText(path: string): Promise<string | null> {
    return this.files.readText(path).catch(() => null);
  }

  // Names in a folder ([] when it cannot be read).
  private async listNames(dir: string): Promise<string[]> {
    const entries = await this.files.list(dir).catch(() => null);
    return entries?.map((e) => e.name) ?? [];
  }

  private setEntry(entry: Entry): void {
    const previous = this.entries.get(entry.id);
    if (previous && this.byKey.get(previous.key) === entry.id) this.byKey.delete(previous.key);
    this.entries.set(entry.id, entry);
    this.keyed(entry);
  }

  // Indexes an entry under its (new) key.
  private keyed(entry: Entry): void {
    this.byKey.set(entry.key, entry.id);
    const name = baseName(entry.key).toLowerCase();
    let ids = this.byName.get(name);
    if (!ids) this.byName.set(name, (ids = new Set()));
    ids.add(entry.id);
  }

  private dropEntry(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (this.byKey.get(entry.key) === id) this.byKey.delete(entry.key);
    this.byName.get(baseName(entry.key).toLowerCase())?.delete(id);
    this.entries.delete(id);
  }

  // Live entries whose file name is `name` (any case).
  private named(name: string): Entry[] {
    const lower = name.toLowerCase();
    const out: Entry[] = [];
    for (const id of this.byName.get(lower) ?? []) {
      const e = this.entries.get(id);
      if (e && !e.trashed && baseName(e.key).toLowerCase() === lower) out.push(e);
    }
    return out;
  }

  private entryAt(key: string): Entry | undefined {
    const id = this.byKey.get(key);
    return id ? this.entries.get(id) : undefined;
  }

  private indexRow(entry: Entry): FileIndexEntry {
    return {
      id: entry.id,
      workspaceId: this.workspaceId,
      path: entry.file ? filePath(entry.key) : `${entry.key}/`,
      mtime: entry.mtime,
      size: entry.size,
      hash: `${INDEX_VERSION}${this.unwritten.has(entry.id) ? AHEAD : ""}:${entry.fmId ? "f" : "-"}:${entry.hash}${entry.fileId ? `:${entry.fileId}` : ""}`,
      lca: entry.lca,
      indexedAt: new Date().toISOString(),
    };
  }

  private async persist(entries: Iterable<Entry>): Promise<void> {
    // One transaction, not one per file (a first open records every file).
    const rows = [...entries].map((e) => this.indexRow(e));
    await this.store.fileIndex.putMany(rows);
    this.settled(rows.map((r) => r.id));
  }

  private async forget(ids: Iterable<string>): Promise<void> {
    const gone = [...ids];
    await this.store.fileIndex.removeMany(gone);
    this.settled(gone);
  }

  private fromRow(row: FileIndexEntry): Entry {
    const dirOnly = row.path.endsWith("/");
    const key = dirOnly ? row.path.slice(0, -1) : row.path.replace(/\.md$/, "");
    const [mark, fm, hash = "", ...fileId] = row.hash.split(":");
    const version = mark!.replace(AHEAD, "");
    return {
      id: row.id,
      key,
      file: !dirOnly,
      dir: dirOnly,
      hash,
      fmId: fm === "f",
      mtime: row.mtime,
      size: row.size,
      ...(fileId.length ? { fileId: fileId.join(":") } : {}),
      lca: row.lca,
      trashed: isTrashKey(key),
      stale: version !== INDEX_VERSION,
    };
  }

  // Live entries directly inside folder `folderKey`.
  private childrenOf(folderKey: string): Entry[] {
    const out: Entry[] = [];
    for (const e of this.entries.values()) {
      if (!e.trashed && parentKey(e.key) === folderKey && e.key !== folderKey) out.push(e);
    }
    return out;
  }

  private subtree(key: string): Entry[] {
    return [...this.entries.values()].filter((e) => isUnder(e.key, key));
  }

  // Moves the keys of `from` and everything under it to `to` (in memory).
  private rekey(from: string, to: string): Entry[] {
    const moved = this.subtree(from);
    for (const e of moved) {
      if (this.byKey.get(e.key) === e.id) this.byKey.delete(e.key);
    }
    for (const e of moved) {
      e.key = rebase(e.key, from, to);
      e.trashed = isTrashKey(e.key);
      this.keyed(e);
    }
    for (const [id, path] of this.basePaths) {
      if (isUnder(path, from)) this.basePaths.set(id, rebase(path, from, to));
    }
    return moved;
  }

  // Keeps `.lydie/ids.json` minimal: an entry only where the id differs from the default rule.
  private noteId(entry: Entry, previousKey?: string): void {
    const ids = this.meta.files.ids;
    if (previousKey !== undefined && ids[previousKey] === entry.id) delete ids[previousKey];
    if (entry.trashed) {
      if (ids[entry.key] === entry.id) delete ids[entry.key];
      return;
    }
    const fallback = defaultId(this.workspaceId, entry.key, entry.fmId ? entry.id : null);
    if (fallback === entry.id) {
      if (ids[entry.key] !== undefined) delete ids[entry.key];
    } else {
      ids[entry.key] = entry.id;
    }
  }

  // ---- Opening

  // Reads `.lydie/` and Obsidian's property types: enough for the blob port and requests that do
  // not need the index. `open` does it first if it was not done.
  async load(): Promise<void> {
    if (this.loaded) return;
    this.meta = await VaultMeta.load(this.files);
    this.types = await obsidianTypes(this.files);
    this.loaded = true;
  }

  // Watches the folder and indexes it, in that order: a change made while the index runs is either
  // read by it or reported, and applied after it. Both are the first task on the queue, so
  // everything queued meanwhile (watcher batches, operations' writes, open documents, rescans)
  // waits for them.
  // `after`: the task holds the queue from now but starts once this settles.
  // `background`: the files that are not notes are found after this resolves.
  async open(options: {
    watch: boolean;
    after?: Promise<unknown>;
    background?: boolean;
  }): Promise<IndexReport> {
    if (!this.loaded) await this.load();
    let report: IndexReport;
    // A folder that cannot be watched is still indexed, then opening fails.
    let unwatched: { error: unknown } | null;
    try {
      [report, unwatched] = await this.queue.run(async () => {
        if (options.after) {
          await Promise.race([options.after.catch(() => {}), this.stopping.promise]);
        }
        const failed = options.watch
          ? await this.startWatching().then(
              () => null,
              (error: unknown) => ({ error }),
            )
          : null;
        const done = await this.index();
        this.indexed = true;
        if (this.unwritten.size > 0) await this.writeNow().catch((e: unknown) => this.fail(e));
        return [done, failed] as const;
      });
    } catch (error) {
      this.foundKnown.resolve();
      if (error === STOPPED) return NOT_INDEXED;
      this.fail(error);
      // A close that came meanwhile has the last word.
      if (!this.closed) this.setStatus({ state: "error" });
      await this.stopWatching().catch((e: unknown) => this.onError(e));
      throw error;
    }
    // Closed while indexing (a window that went away at once).
    if (this.closed) return report;
    const finding = this.findFiles();
    if (!options.background) await finding;
    // Deletes bytes no attachment uses (staged uploads that never became one, purged files):
    // now and every few minutes.
    this.blobCollection = scheduleBlobCollection(
      { db: this.store.ports.db, blob: this.blob },
      { onError: (error) => this.onError(error) },
    );
    if (unwatched) {
      const { error } = unwatched;
      this.setStatus({ error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    if (options.watch) this.setStatus({ watching: true });
    return report;
  }

  private async startWatching(): Promise<void> {
    const watcher = await watchFolder(
      this.files,
      (batch) => this.takeBatch(batch),
      this.options.watch,
    );
    this.watcher = watcher;
    // Closed while it started: `close` had nothing to stop yet.
    if (this.closed) await this.stopWatching();
  }

  // Batches that come while one waits for the queue (a long index) join it.
  private takeBatch(batch: WatchBatch): void {
    if (this.reported) {
      for (const path of batch.paths) this.reported.paths.add(path);
      this.reported.rescan ||= batch.rescan;
      return;
    }
    this.reported = batch;
    void this.queue
      .run(async () => {
        this.reported = null;
        await this.syncPaths(batch.rescan ? [""] : [...batch.paths]);
      })
      .catch((error: unknown) => this.fail(error));
  }

  private async stopWatching(): Promise<void> {
    const watcher = this.watcher;
    this.watcher = null;
    await watcher?.close();
  }

  private fail(error: unknown): void {
    this.onError(error);
    this.setStatus({ error: error instanceof Error ? error.message : String(error) });
  }

  // The folder is being closed: an index still running ends at its next step. The file index is
  // recorded last, so the next open reads again whatever this one did not finish.
  stopIndexing(): void {
    this.stopped = true;
    this.stopping.resolve();
  }

  // Operations that committed meanwhile need the whole index to be written to their files.
  private checkStopped(): void {
    if (this.stopped && this.pending.size === 0 && this.pendingBases.size === 0) throw STOPPED;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.stopIndexing();
    this.closed = true;
    if (this.retry.timer) clearTimeout(this.retry.timer);
    await this.blobCollection?.stop();
    this.blobCollection = null;
    await this.stopWatching();
    this.foundKnown.resolve();
    await this.finding;
    await this.queue.idle();
    for (const id of [...this.sessions.keys()]) this.endSessions(id);
    this.setStatus({ state: "closed", watching: false });
  }

  // Reads what changed since the database last saw the folder and writes it into the database.
  private async index(): Promise<IndexReport> {
    const started = performance.now();
    this.checkStopped();
    this.setStatus({ state: "indexing", indexed: 0, total: 0 });
    const ws = this.workspaceId;
    const scanFolder = (dirs?: Map<string, number>) => {
      this.rootBases = [];
      return scan(this.files, "", {
        excluded: this.excluded,
        cleanTemp: true,
        rootBases: this.rootBases,
        ...(dirs ? { dirs } : {}),
      });
    };
    const [firstScan, trashDisk, rows, docs] = await Promise.all([
      scanFolder(),
      scan(this.files, TRASH_DIR, { excluded: () => false }),
      this.store.fileIndex.list(ws),
      this.store.ports.db.read((tx) => tx.docs.tree(ws, { includeDeleted: true })),
    ]);
    // Later opens compare relation values with the database as it was before the tree is written, so
    // from there on they run to the end.
    const first = rows.length === 0;
    const dbDocs = new Map<string, Document>(docs.map((d) => [d.id, d]));
    this.entries.clear();
    this.byKey.clear();
    this.byName.clear();
    // The database is ahead of the folder for these: their files are written after the index.
    const ahead = new Set<string>();
    const dropped: string[] = [];
    for (const row of rows) {
      if (row.hash.split(":")[0]!.endsWith(AHEAD) && dbDocs.has(row.id)) {
        ahead.add(row.id);
        this.marked.add(row.id);
        this.unwritten.set(row.id, "");
      }
      if (!row.path.startsWith(NO_FILE)) this.setEntry(this.fromRow(row));
      else if (!ahead.has(row.id)) dropped.push(row.id);
    }

    // Trash: only what Lydie put there (trash.json) is part of the workspace.
    const trash = this.meta.files.trash;
    const trashObserved = new Map<string, DiskEntry>();
    for (const [id, record] of Object.entries(trash)) {
      const seen = trashDisk.get(record.key);
      if (seen && (seen.file || seen.dir)) trashObserved.set(record.key, seen);
      else delete trash[id];
    }
    const trashedIds = new Set(Object.keys(trash));

    const live = [...this.entries.values()].filter((e) => !e.trashed);
    const trashed = [...this.entries.values()].filter((e) => e.trashed);
    // A row whose document is missing from the database (a rebuilt or partial database): re-read.
    for (const e of this.entries.values()) if (!dbDocs.has(e.id)) e.stale = true;

    const total = { n: 0 };
    const reads = new Map<string, Read>();
    const gone = new Set<string>();
    let disk = firstScan;
    let taken: Set<string>;
    let plan: Plan;
    let dirs: Map<string, number> | undefined;
    for (let scans = 1; ; scans++) {
      total.n = 0;
      taken = new Set([...this.entries.keys(), ...trashedIds]);
      plan = await this.plan(live, disk, taken, total, undefined, reads);
      if (plan.removed.length > 0 && !(await this.isHere())) throw FOLDER_GONE;
      if (!(await this.mayHaveMoved(plan, gone, dirs, scans))) break;
      dirs = new Map();
      disk = await scanFolder(dirs);
    }
    const trashPlan = await this.plan(trashed, trashObserved, taken, total, (key) => {
      const id = Object.entries(trash).find(([, r]) => r.key === key)?.[0];
      return id ?? null;
    });

    if (trashPlan.removed.length > 0 && !(await this.isHere())) throw FOLDER_GONE;

    // Apply the plans to the in-memory entries.
    const contents = new Map<string, FileContent>();
    const removed = [...plan.removed, ...trashPlan.removed].filter((e) => !ahead.has(e.id));
    for (const e of removed) this.dropEntry(e.id);
    const touched: Entry[] = [];
    const apply = (entry: Entry, obs: Observed, read: Read | null | undefined) => {
      const previousKey = entry.key;
      // A moved entry leaves its old key (links to it there no longer resolve).
      if (previousKey !== obs.key && this.byKey.get(previousKey) === entry.id) {
        this.byKey.delete(previousKey);
      }
      entry.key = obs.key;
      entry.dir = obs.dir;
      entry.trashed = isTrashKey(obs.key);
      entry.stale = false;
      if (ahead.has(entry.id)) {
        // What both last agreed on stays the base its write merges from.
      } else if (obs.file && read) {
        entry.file = true;
        entry.hash = read.hash;
        entry.mtime = read.mtime;
        entry.size = read.size;
        entry.fileId = read.fileId;
        entry.lca = read.text;
        contents.set(entry.id, read.content);
      } else if (obs.file) {
        entry.mtime = obs.file.mtime;
        entry.size = obs.file.size;
        entry.fileId = obs.file.id;
      } else {
        entry.file = false;
        entry.hash = "";
        entry.mtime = 0;
        entry.size = 0;
        entry.lca = null;
      }
      this.setEntry(entry);
      if (read || previousKey !== entry.key) this.noteId(entry, previousKey);
      touched.push(entry);
    };
    for (const p of [...plan.same, ...trashPlan.same]) {
      if (
        p.changed ||
        p.entry.mtime !== p.obs.file?.mtime ||
        p.entry.dir !== p.obs.dir ||
        p.entry.fileId !== p.obs.file?.id
      ) {
        apply(p.entry, p.obs, p.obs.read);
      }
    }
    for (const p of [...plan.moved, ...trashPlan.moved]) apply(p.entry, p.obs, p.obs.read);
    for (const c of [...plan.created, ...trashPlan.created]) {
      const entry: Entry = {
        id: c.id,
        key: c.obs.key,
        file: false,
        dir: false,
        hash: "",
        fmId: c.fmId,
        mtime: 0,
        size: 0,
        lca: null,
        trashed: false,
      };
      apply(entry, c.obs, c.obs.read);
    }

    this.checkStopped();
    for (const id of ahead) contents.delete(id);

    // Desired documents.
    const now = new Date().toISOString();
    const desired = new Map<string, Document>();
    const liveIds = [...this.entries.values()].filter((e) => !e.trashed).map((e) => e.id);
    const sortKeys = this.computeSortKeys(dbDocs);
    for (const entry of this.entries.values()) {
      const existing = dbDocs.get(entry.id);
      if (existing && ahead.has(entry.id)) continue;
      const content = contents.get(entry.id);
      const record = entry.trashed ? trash[entry.id] : undefined;
      let parentId: string | null = this.entryAt(parentKey(entry.key))?.id ?? null;
      // The root of a trashed subtree remembers where it goes back to.
      if (entry.trashed && record?.parentId !== undefined) parentId = record.parentId;
      if (parentId && !this.entries.has(parentId) && !dbDocs.has(parentId)) parentId = null;
      const title = record?.title ?? titleOf(baseName(entry.key));
      const properties = content ? content.properties : (existing?.properties ?? {});
      const sortKey =
        sortKeys.get(entry.id) ??
        record?.sortKey ??
        existing?.sortKey ??
        generateKeyBetween(null, null);
      desired.set(entry.id, {
        id: entry.id,
        workspaceId: ws,
        parentId,
        title,
        sortKey,
        properties,
        createdAt: existing?.createdAt ?? (entry.mtime ? new Date(entry.mtime).toISOString() : now),
        updatedAt: existing?.updatedAt ?? (entry.mtime ? new Date(entry.mtime).toISOString() : now),
        deletedAt: record?.deletedAt ?? null,
        createdBy: existing?.createdBy ?? BRIDGE_REF,
        updatedBy: existing?.updatedBy ?? BRIDGE_REF,
      });
    }

    for (const id of ahead) desired.set(id, dbDocs.get(id)!);
    for (const id of ahead) {
      const doc = desired.get(id)!;
      if (doc.parentId && !desired.has(doc.parentId)) desired.set(id, { ...doc, parentId: null });
    }

    let created = 0;
    let updated = 0;
    const retitled: Document[] = [];
    await this.store.ports.db.write(async (tx) => {
      const purge = [...dbDocs.keys()].filter((id) => !desired.has(id));
      if (purge.length) await tx.docs.purge(purge);
      // New documents in one statement where the store can (a first open inserts them all).
      const fresh = [...desired.values()].filter((doc) => !dbDocs.has(doc.id));
      await tx.docs.insertMany!(fresh);
      created += fresh.length;
      retitled.push(...fresh);
      for (const doc of desired.values()) {
        const existing = dbDocs.get(doc.id);
        if (!existing) continue;
        const patch: Partial<Document> = {};
        if (existing.parentId !== doc.parentId) patch.parentId = doc.parentId;
        if (existing.title !== doc.title) patch.title = doc.title;
        if (existing.sortKey !== doc.sortKey) patch.sortKey = doc.sortKey;
        if (existing.deletedAt !== doc.deletedAt) patch.deletedAt = doc.deletedAt;
        if (JSON.stringify(existing.properties) !== JSON.stringify(doc.properties)) {
          patch.properties = doc.properties;
        }
        if (Object.keys(patch).length) {
          await tx.docs.update(doc.id, { ...patch, updatedAt: now, updatedBy: BRIDGE_REF });
          updated++;
          if (patch.title) retitled.push(doc);
        }
      }
    });

    const treeMs = Math.round(performance.now() - started);

    // Bodies, links and blocks of everything that was read, resolved in memory with the
    // runtime's own rules (the database round trips per link would dominate otherwise).
    const memory = memoryDocs(desired);
    const bodies = [...contents.entries()];
    const chunk = 500;
    // Many bodies are extracted on other threads, a few chunks ahead of the one being written:
    // enough to keep the threads busy, few enough that the extracts are not all held at once.
    const texts = bodies.map(([, content]) => content.body);
    const pool = this.options.extractPool?.(texts) ?? null;
    const extracts: (() => Promise<Extracted[]>)[] = [];
    const schedule = (i: number) => {
      if (i >= texts.length) return;
      const slice = texts.slice(i, i + chunk);
      extracts.push(pool ? pool.extract(slice) : async () => slice.map(extractBody));
    };
    for (let i = 0; i < EXTRACT_AHEAD * chunk; i += chunk) schedule(i);
    try {
      for (let i = 0; i < bodies.length; i += chunk) {
        if (first) this.checkStopped();
        schedule(i + EXTRACT_AHEAD * chunk);
        const xs = await extracts[i / chunk]!();
        const prepared: {
          id: string;
          content: FileContent;
          x: Extracted;
          links: LinkRow[];
          doc: Document;
        }[] = [];
        for (const [j, [id, content]] of bodies.slice(i, i + chunk).entries()) {
          const x = xs[j]!;
          const doc = desired.get(id)!;
          const links: LinkRow[] = [];
          // Body links, then [[links]] in properties (relation values are added once databases
          // are known, see indexDatabases).
          const all = [
            ...x.links.map((link) => ({ link, property: null as string | null })),
            ...propertyLinks(doc.properties).map((link) => ({ link, property: link.property })),
          ];
          for (const { link, property } of all) {
            const targetId = await resolveLink(memory, doc, link);
            links.push({
              id: uuid(),
              workspaceId: ws,
              sourceId: id,
              sourceBlockId: link.sourceBlockId,
              targetId,
              targetRef: link.target,
              targetKey: targetKey(link.target),
              targetHeading: link.heading,
              targetBlockId: link.blockId,
              kind: link.kind,
              syntax: link.syntax,
              sourceProperty: property,
            });
          }
          prepared.push({ id, content, x, links, doc });
        }
        const blocksOf = (id: string, x: Extracted) =>
          x.blocks.map((b) => ({
            docId: id,
            blockId: b.id,
            type: b.type,
            text: b.text,
            order: b.order,
          }));
        await this.store.ports.db.write(async (tx) => {
          // A chunk in a few statements: per-row statements are round trips to the database
          // worker, which dominated a first open.
          await tx.bodies.putMany!(
            prepared.map(({ id, content, x, doc }) => ({
              id,
              workspaceId: ws,
              body: { markdown: content.body, version: bodyVersion(content.body) },
              updatedAt: doc.updatedAt,
              words: x.words ?? x.text,
            })),
          );
          await tx.links.replaceFromMany!(
            prepared.map(({ id, links }) => ({ sourceId: id, links })),
          );
          await tx.blocks!.replaceForMany!(
            prepared.map(({ id, x }) => ({ docId: id, workspaceId: ws, blocks: blocksOf(id, x) })),
          );
        });
        this.setStatus({ indexed: Math.min(i + chunk, bodies.length) });
      }
    } finally {
      await pool?.close();
    }
    // Sources that were not re-read keep their links; new and renamed titles may resolve some of
    // their dangling ones.
    if (contents.size < desired.size && retitled.length) {
      const targets = retitled
        .filter((d) => !d.deletedAt)
        .map((d) => ({ key: linkKey(d.title), targetId: d.id }));
      await this.store.ports.db.write((tx) => tx.links.resolveDanglingMany!(ws, targets));
    }

    if (first) this.checkStopped();
    await this.indexAttachments();
    await this.indexDatabases(disk, contents, trashDisk, dbDocs, ahead);
    await this.relinkMoved(plan.moved.map((p) => p.entry));
    await this.flushSynced();
    await this.forget([...removed.map((e) => e.id), ...dropped]);
    await this.persist(touched);
    for (const key of Object.keys(this.meta.files.ids)) {
      const entry = this.entryAt(key);
      if (!entry || entry.trashed) delete this.meta.files.ids[key];
    }
    await this.meta.flush();

    const report: IndexReport = {
      ms: Math.round(performance.now() - started),
      treeMs,
      documents: liveIds.length,
      read: contents.size,
      created,
      updated,
      moved: plan.moved.length + trashPlan.moved.length,
      removed: removed.length,
    };
    this.setStatus({
      state: "ready",
      documents: liveIds.length,
      indexed: total.n,
      total: total.n,
      lastIndex: report,
    });
    return report;
  }

  // Sort keys for every live folder: `.lydie/order.json` names first, in that order, then the rest
  // by name. Existing keys are kept when they already sort that way.
  private computeSortKeys(dbDocs: Map<string, Document>): Map<string, string> {
    const out = new Map<string, string>();
    const folders = new Map<string, Entry[]>();
    for (const e of this.entries.values()) {
      if (e.trashed) continue;
      const parent = parentKey(e.key);
      let list = folders.get(parent);
      if (!list) folders.set(parent, (list = []));
      list.push(e);
    }
    for (const [folder, children] of folders) {
      const parentId = this.entryAt(folder)?.id ?? null;
      const ordered = this.canonicalOrder(folder, children);
      const keys = ordered.map((e) => {
        const doc = dbDocs.get(e.id);
        return doc && doc.parentId === parentId && !doc.deletedAt ? doc.sortKey : null;
      });
      const present = keys.filter((k): k is string => k !== null);
      const increasing = present.every((k, i) => i === 0 || present[i - 1]! < k);
      if (!increasing) {
        const fresh = generateNKeysBetween(null, null, ordered.length);
        ordered.forEach((e, i) => out.set(e.id, fresh[i]!));
        continue;
      }
      for (let i = 0; i < ordered.length;) {
        if (keys[i] !== null) {
          out.set(ordered[i]!.id, keys[i]!);
          i++;
          continue;
        }
        let j = i;
        while (j < ordered.length && keys[j] === null) j++;
        const fresh = generateNKeysBetween(keys[i - 1] ?? null, keys[j] ?? null, j - i);
        for (let k = i; k < j; k++) out.set(ordered[k]!.id, fresh[k - i]!);
        i = j;
      }
    }
    return out;
  }

  private canonicalOrder<T extends { key: string }>(folder: string, children: T[]): T[] {
    const listed = ownValue(this.meta.files.order, folder) ?? [];
    const byName = new Map(children.map((c) => [baseName(c.key), c]));
    const out: T[] = [];
    for (const name of listed) {
      const c = byName.get(name);
      if (c) {
        out.push(c);
        byName.delete(name);
      }
    }
    const rest = [...byName.values()].sort((a, b) =>
      compareNames(baseName(a.key), baseName(b.key)),
    );
    return [...out, ...rest];
  }

  // Compares what the index knows under some keys with what is on disk: same key, renamed or
  // moved (paired by content hash, then by id, folders by their paired contents), created, removed.
  private async plan(
    known: Entry[],
    observed: Map<string, DiskEntry>,
    taken: Set<string>,
    // The index's progress, reported in the status; null for a rescan.
    progress: { n: number } | null,
    idFor?: (key: string) => string | null,
    // Files read for an earlier plan, by key: not read again while unchanged.
    reads?: Map<string, Read>,
  ): Promise<Plan> {
    const byKey = new Map(known.map((e) => [e.key, e]));
    const same: Plan["same"] = [];
    const fresh: Observed[] = [];
    const toRead: Observed[] = [];
    for (const d of observed.values()) {
      const obs: Observed = { ...d };
      const entry = byKey.get(d.key);
      if (entry) {
        byKey.delete(d.key);
        same.push({ entry, obs, changed: false });
        if (
          d.file &&
          (!entry.file || entry.stale || entry.mtime !== d.file.mtime || entry.size !== d.file.size)
        ) {
          toRead.push(obs);
        }
      } else {
        fresh.push(obs);
        if (d.file) toRead.push(obs);
      }
    }
    if (progress) {
      progress.n += toRead.length;
      this.setStatus({ total: progress.n });
    }
    let done = 0;
    await mapLimit(toRead, 32, async (obs) => {
      if (progress) this.checkStopped();
      const earlier = reads?.get(obs.key);
      if (earlier && earlier.mtime === obs.file?.mtime && earlier.size === obs.file.size) {
        obs.read = earlier;
        return;
      }
      const state = await readFileState(this.files, filePath(obs.key));
      if (!state || state.text === null) {
        obs.read = null;
      } else {
        obs.read = {
          text: state.text,
          hash: state.hash,
          content: readContent(state.text),
          mtime: state.mtime,
          size: state.size,
          ...(state.id !== undefined ? { fileId: state.id } : {}),
        };
        reads?.set(obs.key, obs.read);
      }
      if (progress && ++done % 200 === 0) this.setStatus({ indexed: done });
    });

    for (const p of same) {
      const { entry, obs } = p;
      if (obs.file) {
        p.changed = obs.read ? obs.read.hash !== entry.hash || !entry.file || !!entry.stale : false;
      } else {
        p.changed = entry.file;
      }
    }

    // Pairing.
    const gone = new Map([...byKey.values()].map((e) => [e.id, e]));
    const moved: Plan["moved"] = [];
    const remaining = new Set(fresh.filter((o) => !o.file || o.read));
    const pair = (entry: Entry, obs: Observed, changed: boolean) => {
      gone.delete(entry.id);
      remaining.delete(obs);
      moved.push({ entry, obs, changed });
    };
    const byHash = new Map<string, Entry[]>();
    for (const e of gone.values()) {
      if (!e.file) continue;
      for (const h of new Set([e.hash, e.seen])) {
        if (!h) continue;
        const list = byHash.get(h) ?? [];
        list.push(e);
        byHash.set(h, list);
      }
    }
    for (const obs of [...remaining]) {
      if (!obs.read) continue;
      const candidates = (byHash.get(obs.read.hash) ?? []).filter((e) => gone.has(e.id));
      if (!candidates.length) continue;
      const best =
        candidates.find((e) => baseName(e.key) === baseName(obs.key)) ??
        candidates.find((e) => parentKey(e.key) === parentKey(obs.key)) ??
        candidates[0]!;
      pair(best, obs, false);
    }
    for (const obs of [...remaining]) {
      const id =
        idFor?.(obs.key) ?? ownValue(this.meta.files.ids, obs.key) ?? obs.read?.content.id ?? null;
      const entry = id ? gone.get(id) : undefined;
      if (entry) pair(entry, obs, true);
    }
    // A note without an `id:` that another program edited and moved before the bridge saw either:
    // nothing but the file itself says which document it is.
    const byFile = new Map<string, Entry>();
    for (const e of gone.values()) if (e.file && e.fileId) byFile.set(e.fileId, e);
    for (const obs of [...remaining]) {
      const entry = obs.read?.fileId ? byFile.get(obs.read.fileId) : undefined;
      if (entry && !obs.read?.content.id && gone.has(entry.id)) pair(entry, obs, true);
    }
    if (this.hasPeer) this.splitNotes(same, remaining, moved, observed);
    // Saved by writing a new file over the old one, or in a folder whose files have no identity:
    // only what it says is left to go by.
    if (!idFor) {
      const old = [...gone.values()].filter((e) => e.file && e.lca !== null);
      const now = [...remaining].filter((o) => o.read && !o.read.content.id);
      const pairs = similarNotes(
        old.map((e) => ({ name: baseName(e.key), text: e.lca! })),
        now.map((o) => ({ name: baseName(o.key), text: o.read!.text })),
      );
      for (const [from, to] of pairs) pair(old[from]!, now[to]!, true);
    }
    // Folders follow their contents: walk up from each moved pair while both sides are unpaired
    // folders at the same relative position.
    const goneByKey = new Map([...gone.values()].map((e) => [e.key, e]));
    const freshByKey = new Map([...remaining].map((o) => [o.key, o]));
    for (const m of [...moved]) {
      let from = parentKey(m.entry.key);
      let to = parentKey(m.obs.key);
      while (from !== "" && to !== "") {
        const entry = goneByKey.get(from);
        const obs = freshByKey.get(to);
        if (!entry || !obs || !gone.has(entry.id) || !remaining.has(obs)) break;
        pair(entry, obs, entry.file !== !!obs.file || (!!obs.read && obs.read.hash !== entry.hash));
        from = parentKey(from);
        to = parentKey(to);
      }
    }

    const created: Plan["created"] = [];
    const ordered = [...remaining].sort((a, b) => (a.key < b.key ? -1 : 1));
    for (const obs of ordered) {
      const forced = idFor?.(obs.key);
      const fm = obs.read?.content.id ?? null;
      // Trash records name their ids; they are authoritative.
      const id =
        forced ?? assignId(this.workspaceId, obs.key, fm, this.meta.files.ids, (x) => taken.has(x));
      taken.add(id);
      created.push({ obs, id, fmId: fm !== null && id === fm });
    }
    return { same, moved, created, removed: [...gone.values()] };
  }

  // A note another program moved while its folder stayed: the file's `id:` says which document
  // it is, so that one moves, and the folder it left is a new document with the same children.
  private splitNotes(
    same: Plan["same"],
    remaining: Set<Observed>,
    moved: Plan["moved"],
    observed: ReadonlyMap<string, DiskEntry>,
  ): void {
    const left = new Map(
      same
        .filter((p) => p.entry.file && !p.obs.file && !this.schemas.has(p.entry.id))
        .map((p) => [p.entry.id, p]),
    );
    for (const obs of [...remaining]) {
      const id = obs.read?.content.id;
      const was = id ? left.get(id) : undefined;
      if (!id || !was) continue;
      left.delete(id);
      same.splice(same.indexOf(was), 1);
      remaining.delete(obs);
      moved.push({ entry: was.entry, obs, changed: true });
      remaining.add({ ...observed.get(was.entry.key)! });
      for (const child of [...same]) {
        if (parentKey(child.entry.key) !== was.entry.key) continue;
        same.splice(same.indexOf(child), 1);
        moved.push(child);
      }
    }
  }

  private async indexAttachments(): Promise<void> {
    const records = this.meta.files.attachments;
    if (!Object.keys(records).length) return;
    await this.store.ports.db.write(async (tx) => {
      if (!tx.attachments) return;
      for (const [id, r] of Object.entries(records)) {
        if (await tx.attachments.get(id)) continue;
        await tx.attachments.insert(attachmentOf(id, r));
      }
    });
  }

  // ---- Databases (`<Folder>/<Folder>.base`, see databases.ts)

  // Folders with a database .base file become databases; databases whose file is gone become
  // pages again; row values read from files get their relation and file links resolved.
  private async indexDatabases(
    disk: Map<string, DiskEntry>,
    contents: Map<string, FileContent>,
    trashDisk: Map<string, DiskEntry>,
    before: ReadonlyMap<string, Document>,
    ahead: ReadonlySet<string>,
  ): Promise<void> {
    const listed = (
      (await this.runtime.execute("database.list", { workspaceId: this.workspaceId })) as {
        databases: { id: string }[];
      }
    ).databases;
    const found = new Set<string>();
    for (const { id } of listed) {
      if (!ahead.has(id)) continue;
      found.add(id);
      this.baseDirty.set(id, undefined);
    }
    const apply = async (entry: Entry, path: string) => {
      found.add(entry.id);
      try {
        await this.baseFromDisk(entry, path);
      } catch (error) {
        this.onError(error);
      }
    };
    this.basePaths.clear();
    const strays = [...this.rootBases];
    for (const [key, d] of disk) {
      if (!d.bases?.length) continue;
      const entry = this.entryAt(key);
      const own = entry && !entry.trashed ? await this.pickBase(entry, d.bases) : null;
      for (const name of d.bases) if (name !== own) strays.push(joinKey(key, name));
      if (entry && own && !ahead.has(entry.id)) await apply(entry, joinKey(key, own));
    }
    for (const path of strays.sort()) {
      const entry = await this.adoptBase(path, found);
      if (entry) await apply(entry, path);
    }
    for (const { id } of listed) {
      const entry = this.entries.get(id);
      if (found.has(id) || !entry || entry.trashed) continue;
      try {
        await this.exec("database.delete", { id });
      } catch (error) {
        this.onError(error);
      }
    }
    await this.indexTrashedDatabases(trashDisk);
    this.schemas.clear();
    for (const { id } of (
      (await this.runtime.execute("database.list", { workspaceId: this.workspaceId })) as {
        databases: { id: string }[];
      }
    ).databases) {
      await this.loadSchema(id);
    }
    // Row values: `[[links]]` in relation and file properties become ids.
    const updates: { id: string; properties: Properties }[] = [];
    for (const [id, content] of contents) {
      const entry = this.entries.get(id);
      if (!entry || entry.trashed) continue;
      const parentId = this.entryAt(parentKey(entry.key))?.id ?? null;
      const mapped = this.dbProperties(parentId, content);
      if (JSON.stringify(mapped) !== JSON.stringify(content.properties)) {
        updates.push({ id, properties: mapped });
      }
    }
    if (updates.length) {
      await this.store.ports.db.write(async (tx) => {
        for (const u of updates) {
          await tx.docs.update(u.id, { properties: u.properties });
          // Its property links are now relation ids: rebuild them as the runtime would.
          const doc = await tx.docs.get(u.id);
          if (!doc || !tx.links.from) continue;
          const keep = (await tx.links.from(u.id)).filter((l) => !l.sourceProperty);
          const rows = [...keep, ...(await propertyLinkRows(tx, doc))];
          await tx.links.replaceFrom(u.id, rows);
        }
      });
    }
    try {
      await this.reconcilePairs(contents, before);
    } catch (error) {
      this.onError(error);
    }
    await this.flushBases();
  }

  // After an index, both ends of every two-way relation agree (the runtime's reconcileTwoWay): a
  // relation value edited elsewhere since the last index drives the other end (`before`: the
  // database as it was), and the rest is a union, which also repairs pairs left one-sided. One read
  // per database; only rows that change are written (their files by flushSynced).
  private async reconcilePairs(
    contents: ReadonlyMap<string, FileContent>,
    before: ReadonlyMap<string, Document>,
  ): Promise<void> {
    const pairs = new Map<string, { forward: DatabaseProperty; reverse: DatabaseProperty }>();
    for (const props of this.schemas.values()) {
      for (const p of props) {
        const relation = p.type === "relation" ? p.config.relation : undefined;
        if (!relation?.twoWay || !relation.reversePropertyId) continue;
        const r = this.schemas
          .get(relation.databaseId)
          ?.find((x) => x.id === relation.reversePropertyId);
        if (r?.type !== "relation" || r.config.relation?.databaseId !== p.databaseId) continue;
        const key = [p.id, r.id].sort().join(" ");
        if (!pairs.has(key)) pairs.set(key, { forward: p, reverse: r });
      }
    }
    const rowsOf = new Map<string, Document[]>();
    const read = async (databaseId: string) => {
      let rows = rowsOf.get(databaseId);
      if (!rows) {
        rows = await this.store.ports.db.read((tx) =>
          tx.docs.children(this.workspaceId, databaseId),
        );
        rowsOf.set(databaseId, rows);
      }
      return rows;
    };
    for (const pair of pairs.values()) {
      const { forward, reverse } = pair;
      const own = await read(forward.databaseId);
      const rows =
        forward.databaseId === reverse.databaseId
          ? own
          : [...own, ...(await read(reverse.databaseId))];
      const changed = new Map<string, Properties>();
      for (const row of rows) {
        if (!contents.has(row.id)) continue;
        const was = before.get(row.id)?.properties ?? {};
        for (const p of [forward, reverse]) {
          if (row.parentId !== p.databaseId) continue;
          if (
            JSON.stringify(listOf(was[p.key])) !== JSON.stringify(listOf(row.properties[p.key]))
          ) {
            changed.set(row.id, was);
          }
        }
      }
      const out = reconcileTwoWay(pair, rows, changed);
      if (out.size === 0) continue;
      const parents = new Map(rows.map((r) => [r.id, r.parentId]));
      const updates = new Map<string, { rowId: string; set: Properties; unset: string[] }[]>();
      for (const [rowId, values] of out) {
        const parentId = parents.get(rowId)!;
        const set: Properties = {};
        const unset: string[] = [];
        for (const [key, value] of Object.entries(values)) {
          const p = key === forward.key && parentId === forward.databaseId ? forward : reverse;
          if (value === null) unset.push(p.id);
          else set[p.id] = value;
        }
        const list = updates.get(parentId!) ?? [];
        list.push({ rowId, set, unset });
        updates.set(parentId!, list);
      }
      for (const [databaseId, list] of updates) {
        await this.exec("database.setValues", { databaseId, updates: list, exact: true });
        rowsOf.delete(databaseId);
      }
    }
  }

  // Writes the files of rows that the bridge's own operations changed through a two-way relation
  // (`synced`). A file that already says the same is not written.
  private async flushSynced(): Promise<void> {
    for (const id of this.missing) if (!this.synced.has(id)) this.synced.set(id, {});
    this.missing.clear();
    for (let round = 0; round < 3 && this.synced.size > 0; round++) {
      const ids = [...this.synced.keys()];
      this.synced.clear();
      const placed: Placed[] = [];
      for (const id of ids) {
        const entry = this.entries.get(id);
        if (!entry || entry.trashed || this.isPending(id)) continue;
        placed.push({ entry, created: false, isDatabase: this.schemas.has(id), tidies: true });
      }
      await this.writeContents(placed, new Set(placed.map((p) => p.entry.id)));
    }
    this.synced.clear();
  }

  // Rows whose two-way relation values were edited elsewhere in one rescan: a link either edited
  // end lists stays (reconcileTwoWay's rule), whichever file was applied first. Each row is read as
  // the previous ones' changes left it.
  private async unionEdits(): Promise<void> {
    const edits = [...this.relationEdits];
    this.relationEdits.clear();
    if (edits.length < 2) return;
    for (const [id, values] of edits) {
      const row = await this.store.getDoc(id, { includeBody: false });
      if (!row || row.document.deletedAt) continue;
      const set: Properties = {};
      for (const [key, value] of Object.entries(values)) {
        const now = listOf(row.document.properties[key]);
        const union = [...now, ...listOf(value).filter((x) => !now.includes(x))];
        if (union.length > now.length) set[key] = union;
      }
      if (Object.keys(set).length === 0) continue;
      try {
        await this.exec("doc.setProperties", { id, set });
      } catch (error) {
        this.onError(error);
      }
    }
  }

  // Databases in the trash (a rebuilt index): their folder in `.trash/` still holds the .base file.
  // Operations only make live documents databases, so the document is live for the moment it takes
  // to apply the file (direct writes, no events), then back in the trash as it was.
  private async indexTrashedDatabases(trashDisk: Map<string, DiskEntry>): Promise<void> {
    for (const entry of [...this.entries.values()]) {
      if (!entry.trashed) continue;
      const names = trashDisk.get(entry.key)?.bases;
      if (!names?.length) continue;
      const known = await this.store.ports.db.read(
        async (tx) => (await tx.databases?.get(entry.id)) ?? null,
      );
      if (known) continue;
      const name = await this.pickBase(entry, names);
      if (!name) continue;
      const doc = await this.store.getDoc(entry.id, { includeBody: false });
      const deletedAt = doc?.document.deletedAt;
      if (!deletedAt) continue;
      await this.store.ports.db.write((tx) => tx.docs.update(entry.id, { deletedAt: null }));
      try {
        await this.baseFromDisk(entry, joinKey(entry.key, name));
      } catch (error) {
        this.onError(error);
      } finally {
        await this.store.ports.db.write((tx) => tx.docs.update(entry.id, { deletedAt }));
        this.schemas.delete(entry.id);
        this.baseDirty.delete(entry.id);
      }
    }
  }

  // The .base file of a database folder among the names in it: `<Folder>.base`, or (after the
  // folder was renamed by another program) the file named after the folder it still names, with
  // this document in `lydie.id`. Any other file is one to adopt where it is (`adoptBase`).
  private async pickBase(entry: Entry, names: readonly string[]): Promise<string | null> {
    const canonical = baseFileFor(entry.key);
    if (names.includes(canonical)) return canonical;
    for (const name of names) {
      const text = await this.readText(joinKey(entry.key, name));
      if (text === null) continue;
      const { id, folder } = baseTargetOf(text);
      if (id === entry.id && (folder === null || baseFileFor(folder) === name)) return name;
    }
    return null;
  }

  private basePathOf(entry: Entry): string {
    return this.basePaths.get(entry.id) ?? joinKey(entry.key, baseFileFor(entry.key));
  }

  // The folder a .base file outside its place is the database of, if it may be: the live folder
  // its `lydie.id` names, else the one its filter names, whichever has no file yet (`claimed`:
  // found in this pass). The file is not moved or renamed.
  private async adoptBase(
    path: string,
    claimed: { has(id: string): boolean },
  ): Promise<Entry | null> {
    const text = await this.readText(path);
    if (text === null) return null;
    const { id, folder } = baseTargetOf(text);
    for (const entry of [id ? this.entries.get(id) : undefined, folder && this.entryAt(folder)]) {
      if (!entry || entry.trashed || !entry.dir || claimed.has(entry.id)) continue;
      const home = this.basePathOf(entry);
      if (home !== path && (await exists(this.files, home))) continue;
      this.basePaths.set(entry.id, path);
      return entry;
    }
    return null;
  }

  private async databaseDef(id: string): Promise<DatabaseDefinition | null> {
    try {
      const def = (await this.runtime.execute("database.get", { id })) as DatabaseDefinition;
      return def.database.deletedAt ? null : def;
    } catch (error) {
      if (isLydieError(error) && error.code === "not_found") return null;
      throw error;
    }
  }

  private async loadSchema(id: string): Promise<void> {
    const def = await this.databaseDef(id);
    if (def) this.schemas.set(id, def.properties);
    else this.schemas.delete(id);
  }

  private baseOptions(folder: string) {
    return {
      folder,
      linkFor: (id: string) => this.linkFor(id),
      resolveProperty: (propertyId: string) => {
        for (const props of this.schemas.values()) {
          const p = props.find((x) => x.id === propertyId);
          if (p) return { type: p.type, key: p.key };
        }
        return null;
      },
    };
  }

  // Applies a database folder's .base file (the file wins for what Obsidian understands). A file
  // seen for the first time gets ids derived from the document id, so a rebuild gives the same
  // ones without writing to the file; ids minted for things added later are written back. Merged
  // with what an operation changed since both last agreed. false: an operation came in between, and
  // writing that one merges the file.
  private async baseFromDisk(entry: Entry, path: string, force = false): Promise<boolean> {
    const text = await this.readText(path);
    if (text === null) return true;
    const home = this.basePathOf(entry);
    const current = await this.databaseDef(entry.id);
    // Ahead of the file since before the app started: nothing says what to merge from.
    if (current && this.unwritten.has(entry.id) && !this.agreedBases.has(entry.id)) return false;
    if (
      !force &&
      current &&
      path === home &&
      toBase(baseDefinitionOf(current), this.baseOptions(entry.key)) === text
    ) {
      this.agreedBases.set(entry.id, { text, definition: definitionKey(current) });
      return true;
    }
    const agreed = this.agreedBases.get(entry.id);
    if (
      !force &&
      current &&
      agreed?.text === text &&
      agreed.definition !== definitionKey(current)
    ) {
      return true;
    }
    let n = 0;
    let minted = 0;
    // The file and the database both changed since they last agreed.
    const base =
      current && agreed && agreed.definition !== definitionKey(current)
        ? { text: agreed.text, known: JSON.parse(agreed.definition) as BaseDefinition }
        : null;
    const parts = (def: { properties: readonly PropertyInput[]; views: readonly ViewInput[] }) => ({
      properties: [...def.properties, ...(base?.known.properties ?? [])],
      views: [...def.views, ...(base?.known.views ?? [])],
    });
    const parse = (source: string, existing = current) =>
      fromBase(source, {
        newId: () => {
          minted++;
          return existing ? uuid() : deriveId(this.workspaceId, `base:${entry.id}`, n++);
        },
        ...(existing ? { existing: parts(existing) } : {}),
        types: this.types,
        idFor: (link) => this.idForLink(link),
      });
    const read = parse(text);
    for (const warning of read.warnings) {
      this.onError(new Error(`${path}: ${warning}`));
    }
    // Half written, or broken by hand: what it says of the database is not that all of it is gone.
    if (current && read.warnings.some((w) => w.startsWith("Invalid YAML"))) return true;
    const retargeted = await this.retargetRelations(read.definition.properties);
    if (base && current) {
      // All three as a file says them, so that only what someone changed differs.
      const ours = toBase(baseDefinitionOf(current), this.baseOptions(entry.key));
      read.definition = mergeDefinitions(
        parse(base.text).definition,
        parse(ours).definition,
        read.definition,
      );
      this.baseDirty.set(entry.id, this.baseDirty.get(entry.id));
    }
    if (!current) {
      const title = read.definition.properties.find((p) => p.type === "title");
      const view = read.definition.views[0];
      // Not a database because an operation just made it a page again (or trashed it) and the
      // file is not moved yet: the file is stale.
      const created = await this.unlessPending([entry.id], async (exec) => {
        if (this.pendingBases.has(entry.id)) throw PENDING;
        await exec("database.create", {
          workspaceId: this.workspaceId,
          documentId: entry.id,
          ...(title ? { titlePropertyId: title.id } : {}),
          ...(view ? { viewId: view.id, viewType: view.type } : {}),
        });
      });
      if (!created) return false;
    }
    const now = current ?? (await this.databaseDef(entry.id));
    if (now && !sameDefinition(now, read.definition)) {
      const key = definitionKey(now);
      const applied = await this.unlessPending([], async (exec) => {
        const latest = (await exec("database.get", { id: entry.id })) as DatabaseDefinition;
        // Changed by an operation meanwhile: writing that one merges the file with it.
        if (definitionKey(latest) !== key) throw PENDING;
        await exec("database.setDefinition", { id: entry.id, definition: read.definition });
      });
      if (!applied) return false;
    }
    await this.loadSchema(entry.id);
    const applied = await this.databaseDef(entry.id);
    if (applied) this.agreedBases.set(entry.id, { text, definition: definitionKey(applied) });
    this.settled([entry.id]);
    if (read.id && read.id !== entry.id) {
      this.baseAliases.set(read.id, entry.id);
      await this.retargetTo(read.id);
    }
    // Persist ids minted for an edit made elsewhere and relation targets found under another id,
    // move a renamed folder's file into place, and name the folder where a file Lydie wrote
    // still names the one it was moved from.
    const stale = read.id !== null && read.folder !== null && read.folder !== entry.key;
    if ((current && minted > 0) || retargeted || path !== home || stale) {
      this.baseDirty.set(entry.id, path === home ? undefined : baseName(path));
    }
    return true;
  }

  // A relation names its target database by id, and a database's id is its folder's document id.
  // The folder can have another id here than in the file that wrote the relation (indexed while
  // another Lydie process was still writing the folder, or copied without `.lydie/`), but its own
  // .base still names that id in `lydie.id`: follow it, or the relation points at nothing.
  private async retargetRelations(properties: PropertyInput[]): Promise<boolean> {
    let changed = false;
    for (const p of properties) {
      const relation = p.type === "relation" ? p.config?.relation : undefined;
      if (!relation?.databaseId || this.entries.has(relation.databaseId)) continue;
      const id = await this.databaseNamed(relation.databaseId);
      if (!id) continue;
      p.config = { ...p.config, relation: { ...relation, databaseId: id } };
      changed = true;
    }
    return changed;
  }

  // A database whose file names another id than its folder's arrived after other .base files that
  // relate to it were applied: read those again, so their relations find it.
  private async retargetTo(baseId: string): Promise<void> {
    if (this.retargeting.has(baseId)) return;
    this.retargeting.add(baseId);
    try {
      for (const [id, props] of [...this.schemas]) {
        if (!props.some((p) => p.type === "relation" && p.config.relation?.databaseId === baseId)) {
          continue;
        }
        const entry = this.entries.get(id);
        if (!entry || entry.trashed) continue;
        const path = this.basePathOf(entry);
        if (await exists(this.files, path)) await this.baseFromDisk(entry, path, true);
      }
    } finally {
      this.retargeting.delete(baseId);
    }
  }

  // The folder whose .base file names `baseId` in `lydie.id`. Read from disk, so it does not matter
  // which .base file was applied first.
  private async databaseNamed(baseId: string): Promise<string | null> {
    const alias = this.baseAliases.get(baseId);
    if (alias && this.entries.get(alias)?.trashed === false) return alias;
    for (const e of this.entries.values()) {
      if (e.trashed || !e.dir) continue;
      const text = await this.readText(this.basePathOf(e));
      if (text !== null && baseIdOf(text) === baseId) return e.id;
    }
    return null;
  }

  private async flushBases(): Promise<void> {
    for (const [id, previous] of [...this.baseDirty]) {
      this.baseDirty.delete(id);
      try {
        await this.baseToDisk(id, previous);
      } catch (error) {
        this.baseDirty.set(id, previous);
        this.couldNotWrite(id, error);
      }
    }
  }

  // Writes a database's .base file (only when its text changes). A database turned back into a
  // page has its file moved to the trash.
  private async baseToDisk(id: string, previousName?: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry || entry.trashed) return;
    const dir = entry.key;
    const home = this.basePathOf(entry);
    let def = await this.databaseDef(id);
    this.settled([id]);
    if (!def) {
      this.schemas.delete(id);
      for (const path of [home, previousName && joinKey(dir, previousName)]) {
        if (!path || !(await exists(this.files, path))) continue;
        const name = baseName(path);
        const trashDir = joinKey(TRASH_DIR, entry.key);
        let target = joinKey(trashDir, name);
        for (let i = 1; await exists(this.files, target); i++) {
          target = joinKey(trashDir, `${name.slice(0, -BASE_EXT.length)} ${i}${BASE_EXT}`);
        }
        await this.files.move(path, target);
      }
      return;
    }
    this.schemas.set(id, def.properties);
    await this.files.mkdir(dir);
    if (!entry.dir) {
      entry.dir = true;
      await this.persist([entry]);
    }
    let text = toBase(baseDefinitionOf(def), this.baseOptions(entry.key));
    let from = home;
    let current = await this.readText(home);
    if (current === null && previousName) {
      from = joinKey(dir, previousName);
      current = await this.readText(from);
    }
    const agreed = this.agreedBases.get(id);
    if (current !== null && current !== text && agreed && current !== agreed.text) {
      // Another program changed the file since: its change goes into the database first.
      if (!(await this.baseFromDisk(entry, from))) return;
      this.baseDirty.delete(id);
      def = (await this.databaseDef(id)) ?? def;
      text = toBase(baseDefinitionOf(def), this.baseOptions(entry.key));
    }
    if (from !== home || current !== text) await this.files.write(home, text);
    this.agreedBases.set(id, { text, definition: definitionKey(def) });
    // Files from before a rename that still name this database.
    for (const name of await this.listNames(dir)) {
      if (!name.endsWith(BASE_EXT) || joinKey(dir, name) === home) continue;
      const other = await this.readText(joinKey(dir, name));
      if (name === previousName || (other !== null && baseIdOf(other) === id)) {
        await this.files.remove(joinKey(dir, name));
      }
    }
  }

  // Link target of a document (its vault path without .md) or attachment (its file path).
  private linkFor(id: string): string | null {
    const entry = this.entries.get(id);
    if (entry && !entry.trashed) return entry.key;
    return this.blob.folder.pathOf(id);
  }

  private idForLink(target: string): string | null {
    const clean = target.trim().replace(/^\/+/, "");
    const key = clean.replace(/\.md$/i, "");
    const entry = this.entryAt(key);
    if (entry && !entry.trashed) return entry.id;
    // A relation to a document in the trash keeps pointing at it (as the database does).
    const trashed = this.entryAt(`${TRASH_DIR}/${key}`);
    if (trashed?.trashed) return trashed.id;
    for (const [id, r] of Object.entries(this.meta.files.attachments)) {
      if (r.path === clean && !r.deletedAt) return id;
    }
    // A bare title, if it names one document.
    if (key.includes("/")) return null;
    const found = this.named(key);
    return found.length === 1 ? found[0]!.id : null;
  }

  private rowSchema(parentId: string | null): DatabaseProperty[] | null {
    const props = parentId ? this.schemas.get(parentId) : undefined;
    return props?.filter((p) => p.type === "relation" || p.type === "files") ?? null;
  }

  private twoWay(parentId: string | null): DatabaseProperty[] {
    return (this.rowSchema(parentId) ?? []).filter(
      (p) => p.type === "relation" && p.config.relation?.twoWay,
    );
  }

  // The document a link in a property value names. A relation prefers a page of its database by
  // file name, as the runtime does when a relation adopts the values rows hold.
  private idForValue(p: DatabaseProperty, target: string): string | null {
    const id = this.idForLink(target);
    const databaseId = p.type === "relation" ? p.config.relation?.databaseId : undefined;
    const folder = databaseId ? this.entries.get(databaseId) : undefined;
    if (!folder || folder.trashed) return id;
    const found = id ? this.entries.get(id) : undefined;
    if (found && parentKey(found.key) === folder.key) return id;
    const name = target.trim().replace(/\.md$/i, "").split("/").pop() ?? "";
    const row = this.named(name).find((e) => parentKey(e.key) === folder.key);
    return row?.id ?? id;
  }

  // A file's properties as the database stores them: in rows, relation and file links become ids.
  // `known`: the database's values, when the bridge wrote the file itself. Their ids are the truth
  // and the links only say where those documents are, so a value the file holds as rendered from
  // them, or with links to nothing in their place, stays the ids (`staleLinks` finds such files).
  // Files edited elsewhere are read as written (Obsidian's rules).
  private dbProperties(
    parentId: string | null,
    content: FileContent,
    known?: Properties,
  ): Properties {
    const linked = this.rowSchema(parentId);
    if (!linked?.length || !content.frontmatter) return content.properties;
    const out: Properties = { ...content.properties };
    for (const p of linked) {
      if (!Object.hasOwn(content.frontmatter, p.key)) continue;
      const written = content.frontmatter[p.key];
      const had = ownValue(known, p.key);
      if (had !== undefined && had !== null && sameFileValue(written, this.fileValue(p, had))) {
        out[p.key] = had;
        continue;
      }
      const value = fromFileValue(p, written, { idFor: (t) => this.idForValue(p, t) });
      out[p.key] = had !== undefined && hasIds(had) && hasLinks(value) ? had : value;
    }
    return out;
  }

  // Whether a file the bridge wrote names other documents in relation or file values than the
  // database's ids, which `dbProperties` kept: then it is written again from the database.
  private staleLinks(parentId: string | null, content: FileContent, known: Properties): boolean {
    if (!this.rowSchema(parentId)?.length) return false;
    const kept = this.dbProperties(parentId, content, known);
    return JSON.stringify(kept) !== JSON.stringify(this.dbProperties(parentId, content));
  }

  private fileValue(p: DatabaseProperty, value: NonNullable<Properties[string]>) {
    return toFileValue(p, value, { linkFor: (id) => this.linkFor(id) });
  }

  // The inverse: relation and file ids become `[[path]]` links in the row's frontmatter. `current`:
  // the file's frontmatter, whose links are kept as written where they still name the same
  // documents (a value that already agrees is not rewritten, and a link added to a list leaves the
  // others as they are).
  private fileProperties(
    parentId: string | null,
    properties: Properties,
    current?: Record<string, unknown> | null,
  ): Properties {
    const linked = this.rowSchema(parentId);
    if (!linked?.length) return properties;
    const out: Properties = { ...properties };
    for (const p of linked) {
      const value = out[p.key];
      if (value === undefined || value === null) continue;
      const written = current?.[p.key];
      if (written === undefined || !Array.isArray(value)) {
        out[p.key] = this.fileValue(p, value);
        continue;
      }
      // Obsidian's reading of the link (not a relation's own fallback), so a stale path is renewed.
      const read = fromFileValue(p, written, { idFor: (t) => this.idForLink(t) });
      if (JSON.stringify(read) === JSON.stringify(value) && isFileValue(written)) {
        out[p.key] = written;
        continue;
      }
      const items = Array.isArray(written) ? written : [written];
      const kept = new Map<string, string>();
      for (const [i, id] of (Array.isArray(read) ? read : []).entries()) {
        const text = items[i];
        if (typeof text === "string" && !kept.has(id)) kept.set(id, text);
      }
      const rendered = this.fileValue(p, value);
      out[p.key] = Array.isArray(rendered)
        ? rendered.map((item, i) => kept.get(value[i]!) ?? item)
        : rendered;
    }
    return out;
  }

  // Relation and file values that were links to nothing when their row was read stay as written;
  // documents that arrived or moved since may be what they name. Only rows naming one of their
  // file names are read (all of them the first time). Rows are written as the bridge.
  private async resolveRowLinks(arrived: readonly Entry[]): Promise<string[]> {
    let rows: Document[] = [];
    if (!this.rowLinks) {
      this.rowLinks = { byName: new Map(), ofRow: new Map() };
      for (const [dbId, props] of this.schemas) {
        if (!props.some((p) => p.type === "relation" || p.type === "files")) continue;
        rows.push(
          ...(await this.store.ports.db.read((tx) => tx.docs.children(this.workspaceId, dbId))),
        );
      }
    } else {
      const ids = new Set(this.rowLinks.byName.get("") ?? []);
      for (const e of arrived) {
        for (const id of this.rowLinks.byName.get(baseName(e.key).toLowerCase()) ?? []) ids.add(id);
      }
      if (ids.size === 0) return [];
      rows = [...(await this.readRows([...ids])).values()].map((r) => r.document);
    }
    const changed: string[] = [];
    for (const row of rows) {
      // As the row is now; writing it below notes it again (through its event).
      this.noteRowLinks(row.id, row.parentId, row.deletedAt ? {} : row.properties);
      const linked = row.deletedAt ? null : this.rowSchema(row.parentId);
      if (!linked?.length) continue;
      const set: Properties = {};
      for (const p of linked) {
        const value = row.properties[p.key];
        if (!Array.isArray(value) || !value.some((x) => x.startsWith("[["))) continue;
        const next = fromFileValue(p, value, { idFor: (t) => this.idForValue(p, t) });
        if (JSON.stringify(next) !== JSON.stringify(value)) set[p.key] = next;
      }
      if (Object.keys(set).length === 0) continue;
      try {
        await this.exec("doc.setProperties", { id: row.id, set });
        changed.push(row.id);
      } catch (error) {
        this.onError(error);
      }
    }
    return changed;
  }

  // Records which names a row's unresolved link values wait for (`parentId` undefined or
  // `properties` null: unknown, check it whenever something arrives).
  private noteRowLinks(
    id: string,
    parentId: string | null | undefined,
    properties: Properties | null,
  ): void {
    const links = this.rowLinks;
    if (!links) return;
    for (const name of links.ofRow.get(id) ?? []) links.byName.get(name)?.delete(id);
    links.ofRow.delete(id);
    const names = new Set<string>();
    if (parentId === undefined || properties === null) names.add("");
    else {
      for (const p of this.rowSchema(parentId) ?? []) {
        const value = properties[p.key];
        if (!Array.isArray(value)) continue;
        for (const x of value) if (x.startsWith("[[")) names.add(linkedName(x));
      }
    }
    if (names.size === 0) return;
    links.ofRow.set(id, [...names]);
    for (const name of names) {
      let ids = links.byName.get(name);
      if (!ids) links.byName.set(name, (ids = new Set()));
      ids.add(id);
    }
  }

  // Row values as every operation leaves them, the bridge's own included.
  private trackRowLinks(events: readonly LydieEvent[]): void {
    if (!this.rowLinks) return;
    const moved: string[] = [];
    for (const e of events) {
      if (e.type === "database.changed") {
        // Which properties hold links may have changed: built again when next needed.
        this.rowLinks = null;
        return;
      }
      if (e.type === "doc.created") {
        const { id, parentId, properties } = e.data.document;
        this.noteRowLinks(id, parentId, properties);
      } else if (e.type === "doc.propertiesChanged") {
        const entry = this.entries.get(e.data.id);
        const parentId = entry ? (this.entryAt(parentKey(entry.key))?.id ?? null) : undefined;
        this.noteRowLinks(e.data.id, parentId, e.data.properties);
      } else if (e.type === "doc.moved") {
        moved.push(e.data.id);
      }
    }
    // Into another database, maybe: checked with whatever arrives next.
    for (const id of moved) this.noteRowLinks(id, undefined, null);
  }

  // Rows whose relation or file values point at any of `ids`, so their links follow a move.
  private async rowsReferencing(ids: ReadonlySet<string>): Promise<string[]> {
    const out: string[] = [];
    for (const [dbId, props] of this.schemas) {
      const linked = props.filter((p) => p.type === "relation" || p.type === "files");
      if (!linked.length) continue;
      const rows = await this.store.ports.db.read((tx) => tx.docs.children(this.workspaceId, dbId));
      for (const row of rows) {
        const hit = linked.some((p) => {
          const v = row.properties[p.key];
          return Array.isArray(v) && v.some((x) => ids.has(x));
        });
        if (hit) out.push(row.id);
      }
    }
    return out;
  }

  // ---- External changes (watcher)

  // Rescans the given vault-relative paths and applies what changed as operations.
  async rescan(paths: string[] = [""]): Promise<void> {
    await this.queue.run(() => this.syncPaths(paths));
  }

  get linkFormat(): LinkFormat {
    return this._linkFormat;
  }

  setLinkFormat(format: LinkFormat): void {
    this._linkFormat = format;
  }

  // New attachment folder and exclude patterns (folder settings): notes that become excluded leave
  // the index and come back with their ids when no longer excluded, as with any rescan.
  async setExclusions(attachmentsFolder: string, exclude: readonly string[]): Promise<void> {
    await this.queue.run(async () => {
      this.attachmentsFolder = attachmentsFolder;
      this.excluded = exclusions(attachmentsFolder, exclude);
      this.skipped = globMatcher(exclude);
      await this.syncPaths([""]);
    });
  }

  // `gone`: documents whose files were already missing when this began (see `mayHaveMoved`).
  // Whether the folder is there at all. One without anything is not: `.lydie/` is always in it. A
  // scan of a folder that is gone reads as if every note had been deleted.
  private async isHere(): Promise<boolean> {
    if (await isDirectory(this.files, META_DIR).catch(() => false)) return true;
    const entries = await this.files.list("").catch(() => null);
    return entries?.some((e) => !SYSTEM_NAMES.has(e.name)) ?? false;
  }

  private async syncPaths(rawPaths: string[], gone = new Set<string>(), scans = 1): Promise<void> {
    // Nothing to compare the folder with before it is indexed, or when indexing it failed: a
    // comparison with half of it would create its other notes again.
    if (this.closed || !this.indexed) return;
    this.rescans++;
    this.relationEdits.clear();
    // Paths to the keys whose subtree to rescan; the trash and .lydie are handled separately.
    const roots = new Set<string>();
    // Folders whose .base file changed.
    const baseFolders = new Set<string>();
    let trashTouched = false;
    let filesTouched = false;
    for (const raw of rawPaths) {
      const path = raw.replace(/\/+$/, "");
      // Anything but a note may be a folder with files in it. With `gone`, the folder is only
      // looked at again for notes.
      if (gone.size === 0 && (isVaultFile(path) || !/\.(?:md|base)$/i.test(path)))
        filesTouched = true;
      if (path.startsWith(`${META_DIR}/`) || path === META_DIR) continue;
      if (isTrashKey(path)) {
        trashTouched = true;
        continue;
      }
      if (path.split("/").some(isHiddenName)) continue;
      if (path.endsWith(BASE_EXT)) {
        baseFolders.add(parentKey(path));
        continue;
      }
      const key = path.endsWith(MD) ? path.slice(0, -MD.length) : path;
      if (key !== "" && this.excluded(key)) continue;
      roots.add(key);
    }
    const sorted = [...roots].sort((a, b) => a.length - b.length);
    const tops = new Set<string>();
    // By its parents, not by every top: a checkout reports thousands.
    const covered = (key: string) => {
      for (let k = key; k !== ""; k = parentKey(k)) if (tops.has(k)) return true;
      return tops.has("");
    };
    for (const key of sorted) if (!covered(key)) tops.add(key);

    const dirs = tops.has("") && gone.size > 0 ? new Map<string, number>() : undefined;
    const observed = new Map<string, DiskEntry>();
    for (const top of tops) {
      // A file event names `<key>.md`, a folder event `<key>`: rescanning the key covers both.
      if (top === "") this.rootBases = [];
      const options = {
        excluded: this.excluded,
        rootBases: this.rootBases,
        ...(dirs ? { dirs } : {}),
      };
      for (const [k, d] of await scan(this.files, top, options)) {
        observed.set(k, d);
      }
    }
    const known = [...this.entries.values()].filter((e) => !e.trashed && covered(e.key));
    // A pending delete of `a` and create of `b` arrive as two roots: both are in `known`/`observed`.
    const taken = new Set(this.entries.keys());
    const plan = await this.plan(known, observed, taken, null);
    if (plan.removed.length > 0 && !(await this.isHere())) {
      this.fail(FOLDER_GONE);
      return;
    }
    // Only one of the two may have been reported or seen so far, and applying it alone would purge
    // the document or give its file a new id.
    if (await this.mayHaveMoved(plan, gone, dirs, scans)) {
      await this.syncPaths([...rawPaths, ""], gone, scans + 1);
      if (filesTouched) this.findFilesLater();
      return;
    }
    const changedIds = await this.applyPlan(plan);
    await this.unionEdits();
    // Another program moved documents: rows that relate to them still name their old paths.
    await this.relinkMoved(plan.moved.map((m) => m.entry));
    if (trashTouched) changedIds.push(...(await this.syncTrash()));
    // Folders that arrived or moved may carry a database; a full rescan checks every database.
    for (const item of [...plan.created, ...plan.moved]) {
      if (item.obs.bases?.length) baseFolders.add(item.obs.key);
    }
    if (tops.has("")) {
      if (this.rootBases.length) baseFolders.add("");
      for (const [key, d] of observed) if (d.bases?.length) baseFolders.add(key);
      for (const id of this.schemas.keys()) {
        const entry = this.entries.get(id);
        if (entry) baseFolders.add(entry.key);
      }
    }
    changedIds.push(...(await this.syncBases(baseFolders)));
    if (plan.created.length || plan.moved.length) {
      const arrived = [...plan.created.map((c) => c.id), ...plan.moved.map((m) => m.entry.id)]
        .map((id) => this.entries.get(id))
        .filter((e): e is Entry => e !== undefined);
      changedIds.push(...(await this.resolveRowLinks(arrived)));
    }
    await this.flushBases();
    await this.flushSynced();
    await this.meta.flush();
    await this.settleUnwritten();
    if (filesTouched) this.findFilesLater();
    if (changedIds.length) {
      for (const listener of this.changeListeners) listener({ ids: changedIds });
    }
  }

  // Whether the whole folder must be scanned (again) before this plan is applied, because another
  // program may have moved a file between a place the scan covered and one it did not, or between
  // two folders while it ran: a scan lists them one after another, so it can find a moved file in
  // neither place, or in both. A file is gone, or a new one is new, only when a scan of the whole
  // folder that began after the old place was empty says so. `gone` collects the documents whose
  // place is known to be empty: each asks for one more scan. A file can move again during that one,
  // so it counts only when the folders it listed (`dirs`) stayed as they were.
  private async mayHaveMoved(
    plan: Plan,
    gone: Set<string>,
    dirs: ReadonlyMap<string, number> | undefined,
    scans: number,
  ): Promise<boolean> {
    if (await this.newlyGone(plan, gone)) return true;
    if (!dirs || scans >= MAX_SCANS || !plan.removed.some((e) => e.file)) return false;
    return !(await unchanged(this.files, dirs));
  }

  private async newlyGone(plan: Plan, gone: Set<string>): Promise<boolean> {
    const before = gone.size;
    for (const e of plan.removed) if (e.file) gone.add(e.id);
    if (this.hasPeer) {
      for (const { entry, obs } of plan.same) if (entry.file && !obs.file) gone.add(entry.id);
    }
    // New files that would have been paired with a document (by content or id, as `plan` does) had
    // its old place been seen empty.
    const hashes = new Set<string>();
    const ids = new Set<string>();
    const fileIds = new Set<string>();
    const named = new Set<Entry>();
    for (const { obs } of plan.created) {
      if (!obs.read) continue;
      if (!obs.read.content.id) for (const e of this.named(baseName(obs.key))) named.add(e);
      hashes.add(obs.read.hash);
      const id = ownValue(this.meta.files.ids, obs.key) ?? obs.read.content.id;
      if (id) ids.add(id);
      else if (obs.read.fileId) fileIds.add(obs.read.fileId);
    }
    if (hashes.size === 0) return gone.size > before;
    const moved = new Set(plan.moved.map((m) => m.entry.id));
    for (const e of this.entries.values()) {
      if (!e.file || e.trashed || gone.has(e.id) || moved.has(e.id)) continue;
      const known = ids.has(e.id) || (e.fileId !== undefined && fileIds.has(e.fileId));
      if (!hashes.has(e.hash) && !(e.seen && hashes.has(e.seen)) && !known && !named.has(e)) {
        continue;
      }
      if (!(await this.present(e))) gone.add(e.id);
    }
    return gone.size > before;
  }

  // Re-reads the .base files of these folders ("": the top): a new or edited file is applied, a
  // database whose file is gone becomes a page again. Every file is placed before any database is
  // given up, so a file moved between two of the folders keeps its database.
  private async syncBases(folders: ReadonlySet<string>): Promise<string[]> {
    if (folders.size === 0) return [];
    const lost = new Set<string>();
    for (const [id, path] of [...this.basePaths]) {
      const entry = this.entries.get(id);
      if (!entry || entry.trashed || !this.schemas.has(id)) continue;
      if (!isTrashKey(path) && (await exists(this.files, path))) continue;
      this.basePaths.delete(id);
      lost.add(id);
    }
    const claims = new Map<string, string>();
    const strays: string[] = [];
    for (const folder of folders) {
      const names = (await this.listNames(folder)).filter((n) => n.endsWith(BASE_EXT));
      const at = folder === "" ? undefined : this.entryAt(folder);
      const entry = at && !at.trashed ? at : null;
      let own: string | null = null;
      try {
        own = entry ? await this.pickBase(entry, names) : null;
      } catch (error) {
        this.onError(error);
      }
      for (const name of names) if (name !== own) strays.push(joinKey(folder, name));
      if (!entry) continue;
      if (own) {
        // A file in its own place replaces one adopted from elsewhere.
        if (own === baseFileFor(entry.key)) this.basePaths.delete(entry.id);
        claims.set(entry.id, joinKey(folder, own));
      } else if (this.schemas.has(entry.id) && !this.basePaths.has(entry.id)) {
        lost.add(entry.id);
      }
    }
    for (const path of strays.sort()) {
      const entry = await this.adoptBase(path, claims);
      if (entry) claims.set(entry.id, path);
    }
    const changed: string[] = [];
    for (const [id, path] of claims) {
      lost.delete(id);
      try {
        await this.baseFromDisk(this.entries.get(id)!, path);
        changed.push(id);
      } catch (error) {
        this.onError(error);
      }
    }
    for (const id of lost) {
      if (!this.schemas.has(id)) continue;
      try {
        await this.exec("database.delete", { id });
        this.schemas.delete(id);
        this.settled([id]);
        changed.push(id);
      } catch (error) {
        this.onError(error);
      }
    }
    return changed;
  }

  private exec(id: OperationId, input: Record<string, unknown>): Promise<unknown> {
    return this.runtime.execute(id, input as never, { actor: BRIDGE_ACTOR, history: false });
  }

  // What the folder makes of a change of this app's own. It is no change by anyone else.
  private tidy(id: OperationId, input: Record<string, unknown>): Promise<unknown> {
    return this.runtime.execute(id, input as never, {
      actor: BRIDGE_ACTOR,
      history: false,
      tidies: true,
    });
  }

  // An operation changed the document and its file is not written yet (or its write failed).
  private isPending(id: string): boolean {
    return this.pending.has(id) || this.unwritten.has(id);
  }

  // Runs operations in one transaction, unless an operation changed one of `ids`, or one given to
  // `check` on the way, and its file is not written yet: then nothing is changed. Returns whether
  // it ran. This cannot miss one: there is one writer at a time, and an operation is in `pending`
  // (its events are published in the same turn its commit resolves) before the next transaction's
  // first statement returns. It asks what happened, and compares nothing: what a file says and what
  // the database holds differ in too many rightful ways to tell an operation's change from them.
  // `written`: operations per document that the caller is writing, which do not count.
  private async unlessPending(
    ids: readonly string[],
    run: (exec: Exec, check: (ids: readonly string[]) => void) => Promise<void>,
    written: ReadonlyMap<string, number> = new Map(),
    // Only what the folder made of this app's own change (`ExecuteOptions.tidies`).
    tidies = false,
  ): Promise<boolean> {
    const check = (changing: readonly string[]) => {
      const ahead = (id: string) =>
        (this.pending.get(id) ?? 0) + (this.unwritten.has(id) ? 1 : 0) > (written.get(id) ?? 0);
      if (changing.some(ahead)) throw PENDING;
    };
    try {
      await this.runtime.transaction(
        "Changes by another program",
        async (ops) => {
          check(ids);
          const byId = ops as unknown as Record<
            string,
            Record<string, (input: unknown) => Promise<unknown>>
          >;
          await run((id, input) => {
            const [group, name] = id.split(".") as [string, string];
            return byId[group]![name]!(input);
          }, check);
        },
        { actor: BRIDGE_ACTOR, history: false, tidies },
      );
      return true;
    } catch (error) {
      if (error === PENDING) return false;
      throw error;
    }
  }

  private async applyPlan(plan: Plan): Promise<string[]> {
    const changed: string[] = [];
    const ws = this.workspaceId;
    // Removals first (a removed name may be reused by a created one), parents first: deleting a
    // document deletes its subtree.
    const removals = [...plan.removed].sort((a, b) => a.key.length - b.key.length);
    const kept = new Set<string>();
    // The file index is recorded once, at the end: a crash before then re-reads these files on
    // the next open, which finds their documents by id.
    const forgotten: string[] = [];
    const touched = new Map<string, Entry>();
    for (const entry of removals) {
      if (this.entries.get(entry.id) !== entry) continue;
      // Changed by an operation whose file is not written yet: writing it recreates the file.
      if (this.isPending(entry.id)) continue;
      try {
        const doc = await this.store.getDoc(entry.id, { includeBody: false });
        if (doc) {
          const removed = await this.unlessPending([entry.id], async (exec, check) => {
            if (!doc.document.deletedAt) {
              const { deletedIds } = (await exec("doc.delete", { id: entry.id })) as {
                deletedIds: string[];
              };
              check(deletedIds);
            }
            await exec("doc.purge", { id: entry.id });
          });
          if (!removed) {
            // Kept for a document inside it; looked at again once that is written.
            if (!this.isPending(entry.id)) kept.add(entry.id);
            continue;
          }
        }
      } catch (error) {
        this.onError(error);
      }
      const gone = this.subtree(entry.key);
      for (const e of gone) {
        this.dropEntry(e.id);
        this.endSessions(e.id);
        if (this.meta.files.ids[e.key] === e.id) delete this.meta.files.ids[e.key];
        changed.push(e.id);
        forgotten.push(e.id);
      }
    }

    if (kept.size > 0) {
      void this.queue
        .run(() => this.syncPaths([""], kept))
        .catch((error: unknown) => this.fail(error));
    }

    // Moves and creations, parents before children.
    type Item =
      | { kind: "moved"; entry: Entry; obs: Observed; changed: boolean }
      | { kind: "created"; obs: Observed; id: string; fmId: boolean };
    const items: Item[] = [
      ...plan.moved.map((m) => ({ kind: "moved" as const, ...m })),
      ...plan.created.map((c) => ({ kind: "created" as const, ...c })),
    ].sort((a, b) => a.obs.key.split("/").length - b.obs.key.split("/").length);

    // Rekey moved entries first so parents resolve by their new keys.
    for (const item of items) {
      if (item.kind !== "moved") continue;
      const previous = item.entry.key;
      if (this.byKey.get(previous) === item.entry.id) this.byKey.delete(previous);
      item.entry.key = item.obs.key;
      item.entry.trashed = isTrashKey(item.entry.key);
      this.keyed(item.entry);
      this.noteId(item.entry, previous);
    }
    for (const item of items) {
      if (item.kind !== "created") continue;
      this.setEntry({
        id: item.id,
        key: item.obs.key,
        file: false,
        dir: false,
        hash: "",
        fmId: item.fmId,
        mtime: 0,
        size: 0,
        lca: null,
        trashed: false,
      });
    }

    for (const item of items) {
      const id = item.kind === "moved" ? item.entry.id : item.id;
      const entry = this.entries.get(id)!;
      const read = item.obs.read;
      const parentId = this.entryAt(parentKey(entry.key))?.id ?? null;
      const title = titleOf(baseName(entry.key));
      let applied = true;
      try {
        if (item.kind === "created") {
          await this.execPlaced(entry, parentId, "doc.create", {
            workspaceId: ws,
            id,
            parentId,
            title,
            properties: read ? this.dbProperties(parentId, read.content) : {},
            ...(read ? { markdown: read.content.body } : {}),
          });
        } else {
          const doc = await this.store.getDoc(id, { includeBody: true });
          // Trashed by an operation whose files are still to be moved: it stays as that says.
          const live = doc !== null && doc.document.deletedAt === null;
          const moved = live && doc.document.parentId !== parentId;
          const renamed = live && doc.document.title !== title;
          if (moved) await this.execPlaced(entry, parentId, "doc.move", { id, parentId });
          if (renamed) await this.exec("doc.rename", { id, title });
          if (doc && read && (item.changed || doc.body?.markdown !== read.content.body)) {
            // The row read above is current unless this moved or renamed it.
            applied = await this.contentFromDisk(id, item.obs, moved || renamed ? undefined : doc);
          }
        }
      } catch (error) {
        this.onError(error);
        // Its folder went into the trash meanwhile: an entry without a document would hide it.
        if (item.kind === "created" && !(await this.store.getDoc(id, { includeBody: false }))) {
          this.dropEntry(id);
          continue;
        }
        applied = item.kind === "created";
      }
      if (applied) this.applyObserved(entry, item.obs);
      else this.observedOnly(entry, item.obs);
      this.noteId(entry);
      touched.set(entry.id, entry);
      changed.push(id);
    }

    // Same key, changed content (or a folder gaining or losing its note).
    for (const { entry, obs, changed: contentChanged } of plan.same) {
      const dirChanged = entry.dir !== obs.dir;
      if (!contentChanged && !dirChanged) {
        if (obs.file && obs.file.mtime !== entry.mtime) {
          entry.mtime = obs.file.mtime;
          touched.set(entry.id, entry);
        }
        continue;
      }
      let applied = true;
      if (contentChanged) {
        applied = await this.contentFromDisk(entry.id, obs);
        if (applied) changed.push(entry.id);
      }
      if (applied) this.applyObserved(entry, obs);
      else this.observedOnly(entry, obs);
      touched.set(entry.id, entry);
      if (applied && contentChanged && obs.read) await this.notifySession(entry.id, obs.read.text);
    }
    await this.forget(forgotten);
    await this.persist(touched.values());
    return changed;
  }

  // Applies a file's content to its document, unless an operation changed the document and its
  // file is not written yet: writing that operation will merge the two (its base is the entry's
  // last agreed text, which is therefore left as it is). Returns whether it was applied.
  private async contentFromDisk(
    id: string,
    obs: Observed,
    read?: DocWithBody | null,
  ): Promise<boolean> {
    if (this.isPending(id)) return false;
    const doc = read !== undefined ? read : await this.store.getDoc(id, { includeBody: true });
    if (!doc) return true;
    const content = obs.read ? obs.read.content : readContent("");
    const body = doc.body?.markdown ?? null;
    let applied = false;
    try {
      const ran = await this.unlessPending([id], async (exec) => {
        applied = await this.applyContent(id, doc.document, body, content, doc.body?.version, exec);
      });
      return ran && applied;
    } catch (error) {
      // Not agreed: else the next write from the database would replace the file unasked.
      this.onError(error);
      return false;
    }
  }

  // The file changed but its content was not applied (see contentFromDisk): keep the agreed state
  // for the merge, remember what is on disk for rename pairing.
  private observedOnly(entry: Entry, obs: Observed): void {
    entry.dir = obs.dir;
    if (obs.read) entry.seen = obs.read.hash;
  }

  private applyObserved(entry: Entry, obs: Observed): void {
    entry.dir = obs.dir;
    entry.stale = false;
    entry.seen = undefined;
    entry.ahead = undefined;
    if (obs.file && obs.read) {
      entry.file = true;
      entry.hash = obs.read.hash;
      entry.mtime = obs.read.mtime;
      entry.size = obs.read.size;
      entry.fileId = obs.read.fileId;
      entry.lca = obs.read.text;
    } else if (obs.file) {
      entry.mtime = obs.file.mtime;
      entry.size = obs.file.size;
      entry.fileId = obs.file.id;
    } else {
      entry.file = false;
      entry.hash = "";
      entry.mtime = 0;
      entry.size = 0;
      entry.lca = null;
    }
  }

  // Makes a document's body and properties in the database match file content (as the bridge).
  // Returns false when the body changed in the database since `body` was read (an operation
  // committed meanwhile): then nothing is applied, and writing that operation merges both sides.
  // `own`: the bridge wrote the file (see dbProperties).
  private async applyContent(
    id: string,
    doc: Document,
    body: string | null,
    content: FileContent,
    version?: string,
    exec: Exec = (op, input) => this.exec(op, input),
    own = false,
  ): Promise<boolean> {
    if (body !== content.body) {
      try {
        await exec("doc.updateBody", {
          id,
          markdown: content.body,
          ...(version !== undefined ? { expectedVersion: version } : {}),
        });
      } catch (error) {
        if (isLydieError(error) && error.code === "conflict") return false;
        throw error;
      }
    }
    const properties = this.dbProperties(doc.parentId, content, own ? doc.properties : undefined);
    const set: Properties = {};
    const unset: string[] = [];
    for (const [key, value] of Object.entries(properties)) {
      if (JSON.stringify(doc.properties[key]) !== JSON.stringify(value)) set[key] = value;
    }
    for (const key of Object.keys(doc.properties)) {
      if (!Object.hasOwn(properties, key)) unset.push(key);
    }
    if (Object.keys(set).length || unset.length) {
      await exec("doc.setProperties", { id, set, unset });
      if (JSON.stringify(this.synced.get(id)) === JSON.stringify(properties))
        this.synced.delete(id);
      if (!own) {
        const edited = this.twoWay(doc.parentId).filter(
          (p) => Object.hasOwn(set, p.key) || unset.includes(p.key),
        );
        if (edited.length) {
          this.relationEdits.set(
            id,
            Object.fromEntries(edited.map((p) => [p.key, properties[p.key] ?? null])),
          );
        }
      }
    }
    return true;
  }

  // Runs an operation that puts a document from disk among its siblings. The sibling it goes next to
  // can be moved or deleted by an operation that commits first: then the place is looked up again,
  // and at last left to the operation, since a file without a document would stay unseen.
  private async execPlaced(
    entry: Entry,
    parentId: string | null,
    id: "doc.create" | "doc.move",
    input: Record<string, unknown>,
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const placement = await this.placement(entry, parentId);
      try {
        await this.exec(id, { ...input, ...placement });
        return;
      } catch (error) {
        const anchored = "afterId" in placement || "beforeId" in placement;
        if (!anchored || !isLydieError(error) || error.code !== "invalid_input") throw error;
      }
    }
    await this.exec(id, input);
  }

  // Where a document coming from disk goes among its live siblings, following the canonical order.
  private async placement(
    entry: Entry,
    parentId: string | null,
  ): Promise<{ afterId?: string; beforeId?: string }> {
    const folder = parentKey(entry.key);
    const siblings = await this.store.ports.db.read((tx) =>
      tx.docs.children(this.workspaceId, parentId),
    );
    const placed = new Set(siblings.map((d) => d.id));
    const ordered = this.canonicalOrder(folder, this.childrenOf(folder));
    const at = ordered.findIndex((e) => e.id === entry.id);
    for (let i = at - 1; i >= 0; i--) {
      const id = ordered[i]!.id;
      if (placed.has(id) && id !== entry.id) return { afterId: id };
    }
    for (let i = at + 1; i < ordered.length; i++) {
      const id = ordered[i]!.id;
      if (placed.has(id) && id !== entry.id) return { beforeId: id };
    }
    return {};
  }

  // Trashed files that vanished (emptied by another program) are purged.
  private async syncTrash(): Promise<string[]> {
    const out: string[] = [];
    for (const [id, record] of Object.entries(this.meta.files.trash)) {
      const present =
        (await exists(this.files, filePath(record.key))) ||
        (await isDirectory(this.files, record.key));
      if (present) continue;
      if (!(await this.isHere())) {
        this.fail(FOLDER_GONE);
        break;
      }
      delete this.meta.files.trash[id];
      try {
        if (await this.store.getDoc(id, { includeBody: false })) {
          await this.exec("doc.purge", { id });
        }
      } catch (error) {
        this.onError(error);
      }
      this.dropEntry(id);
      await this.forget([id]);
      out.push(id);
    }
    return out;
  }

  // ---- Operations → files

  // The runtime's events port: runs after an operation commits and resolves once the folder
  // reflects it, so an operation is complete only when its files have landed (plan §1).
  // Operations that commit while earlier ones wait for the queue share their write: a burst of
  // renames (typing a title) renames the file and rewrites the links to it once.
  async handleEvents(events: readonly LydieEvent[]): Promise<void> {
    if (events.length === 0 || this.closed) return;
    this.trackRowLinks(events);
    const own = (e: LydieEvent) => e.actor.type === "system" && e.actor.id === BRIDGE_ACTOR.id;
    for (const e of events) {
      if (own(e) && e.type === "doc.propertiesChanged")
        this.synced.set(e.data.id, e.data.properties);
    }
    if (events.every(own)) return;
    const ids = idsOf(events);
    const bases = events.flatMap((e) => (e.type === "database.changed" ? [e.data.id] : []));
    // Until their files are written, these documents are ahead of the folder: a watcher batch must
    // not overwrite them from disk (it would undo the operation).
    for (const id of ids) this.pending.set(id, (this.pending.get(id) ?? 0) + 1);
    for (const id of bases) this.pendingBases.set(id, (this.pendingBases.get(id) ?? 0) + 1);
    let batch = this.waiting;
    if (batch) {
      batch.events.push(...events);
      batch.ids.push(...ids);
      batch.bases.push(...bases);
    } else {
      const next: WriteBatch = {
        events: [...events],
        ids: [...ids],
        bases: [...bases],
        done: Promise.resolve(),
      };
      this.waiting = batch = next;
      next.done = this.queue.run(
        async () => {
          // Operations from now on wait for the next batch.
          if (this.waiting === next) this.waiting = null;
          const counts = new Map<string, number>();
          for (const id of next.ids) counts.set(id, (counts.get(id) ?? 0) + 1);
          try {
            await this.writeNow(next.events, counts);
          } finally {
            for (const [ids, pending] of [
              [next.ids, this.pending],
              [next.bases, this.pendingBases],
            ] as const) {
              for (const id of ids) {
                const n = (pending.get(id) ?? 1) - 1;
                if (n > 0) pending.set(id, n);
                else pending.delete(id);
              }
            }
          }
        },
        { urgent: true },
      );
    }
    await batch.done;
  }

  // Writes what the operations changed, and what the folder would not take before.
  private async writeNow(
    events: readonly LydieEvent[] = [],
    counts = new Map<string, number>(),
  ): Promise<void> {
    const again = [...this.unwritten.keys()];
    const ids = [...new Set([...idsOf(events), ...again])];
    for (const id of again) counts.set(id, (counts.get(id) ?? 0) + 1);
    const failed = new Map<string, string>();
    this.writing = counts;
    this.failed = failed;
    try {
      await this.writeEvents(events, ids);
    } catch (error) {
      for (const id of ids) failed.set(id, whyUnsaved(error));
      throw error;
    } finally {
      this.writing = null;
      this.failed = null;
      for (const id of again) if (!failed.has(id)) this.unwritten.delete(id);
      for (const [id, why] of failed) this.unwritten.set(id, why);
      await this.settleUnwritten();
    }
  }

  private couldNotWrite(id: string, error: unknown): void {
    (this.failed ?? this.unwritten).set(id, whyUnsaved(error));
    // It never got a file: made anew by the next try.
    const entry = this.entries.get(id);
    if (entry && !entry.file && !entry.dir) this.dropEntry(id);
    this.fail(error);
  }

  // Marks what is unwritten in the file index, tells the windows, and sets the next try.
  private async settleUnwritten(): Promise<void> {
    const now = [...this.unwritten.keys()];
    if (now.length === 0 && this.marked.size === 0) return;
    const saved = [...this.marked].filter((id) => !this.unwritten.has(id));
    const rows = [...now.filter((id) => !this.marked.has(id)), ...saved].flatMap((id) => {
      const entry = this.entries.get(id);
      if (entry) return this.indexRow(entry);
      if (!this.unwritten.has(id)) return [];
      return {
        id,
        workspaceId: this.workspaceId,
        path: NO_FILE + id,
        mtime: 0,
        size: 0,
        hash: `${INDEX_VERSION}${AHEAD}:-:`,
        lca: null,
        indexedAt: new Date().toISOString(),
      };
    });
    await this.store.fileIndex.putMany(rows);
    await this.forget(saved.filter((id) => !this.entries.has(id)));
    this.marked.clear();
    for (const id of now) this.marked.add(id);

    const reason = now.map((id) => this.unwritten.get(id)!).find((why) => why !== "") ?? "";
    const before = this._unsaved;
    this._unsaved = now.length === 0 ? null : { ids: now, reason };
    if (JSON.stringify(before) !== JSON.stringify(this._unsaved)) {
      if (before && !this._unsaved) this.setStatus({ error: null });
      for (const listener of this.unsavedListeners) listener();
    }

    if (this.retry.timer) clearTimeout(this.retry.timer);
    this.retry.timer = null;
    if (now.length === 0) {
      this.retry.after = this.options.retryMs ?? RETRY_MS;
      return;
    }
    if (this.closed) return;
    const timer = setTimeout(() => {
      this.retry.timer = null;
      this.retry.after = Math.min(this.retry.after * 2, RETRY_MAX_MS);
      if (this.closed) return;
      this.queue
        .run(() => this.writeNow(), { urgent: true })
        .catch((error: unknown) => this.fail(error));
    }, this.retry.after);
    (timer as { unref?: () => void }).unref?.();
    this.retry.timer = timer;
  }

  // Pages whose files the folder would not take; null: none. The same object until it changes.
  get unsaved(): Unsaved | null {
    return this._unsaved;
  }

  onUnsaved(listener: () => void): () => void {
    this.unsavedListeners.add(listener);
    return () => this.unsavedListeners.delete(listener);
  }

  private async writeEvents(events: readonly LydieEvent[], ids: string[]): Promise<void> {
    const attachments = events.some((e) => e.type.startsWith("attachment."));
    // Schema first: whether a document is a database, and how its rows' values are written.
    for (const e of events) {
      if (e.type !== "database.changed") continue;
      await this.loadSchema(e.data.id);
      this.baseDirty.set(e.data.id, this.baseDirty.get(e.data.id));
    }
    // Written now, the folder would be made again with these files alone.
    if (!(await this.isHere())) throw FOLDER_GONE;
    const touchedFolders = new Set<string>();
    try {
      // Places one at a time (names, moves and the trash depend on each other), then contents.
      const rows = await this.readRows(ids);
      const rescans = this.rescans;
      const placed: Placed[] = [];
      for (const id of ids) {
        try {
          // A rescan meanwhile may have applied changes from disk: read again.
          const doc = this.rescans === rescans ? (rows.get(id)?.document ?? null) : undefined;
          const p = await this.placeDoc(id, touchedFolders, new Set(), false, doc);
          if (p) placed.push(p);
        } catch (error) {
          this.couldNotWrite(id, error);
        }
      }
      await this.writeContents(placed, propertiesOnly(events));
      // Rows whose values were links to nothing may name a new document (Obsidian's rules).
      const created = placed.filter((p) => p.created).map((p) => p.entry);
      if (created.length) await this.resolveRowLinks(created);
      for (const folder of touchedFolders) await this.syncOrder(folder);
      if (attachments) await this.syncAttachments(events);
      await this.flushBases();
      await this.flushSynced();
    } finally {
      await this.persistDeferred();
      await this.meta.flush();
    }
  }

  // Documents with their bodies where `withBody` names them (body undefined: not read), in one
  // read rather than a round trip per document.
  private async readRows(
    ids: readonly string[],
    withBody: ReadonlySet<string> = new Set(),
  ): Promise<Map<string, Row>> {
    return this.store.ports.db.read(async (tx) => {
      const docs = tx.docs.getMany
        ? await tx.docs.getMany(ids)
        : (await Promise.all(ids.map((id) => tx.docs.get(id)))).filter((d) => d !== null);
      const out = new Map<string, Row>();
      for (const document of docs) {
        out.set(document.id, {
          document,
          body: withBody.has(document.id) ? await tx.bodies.get(document.id) : undefined,
        });
      }
      return out;
    });
  }

  // Makes the files of one document match the database.
  private async syncDocToDisk(id: string, folders: Set<string>, visiting: Set<string>) {
    const placed = await this.placeDoc(id, folders, visiting);
    if (placed) await this.writeContents([placed], new Set());
  }

  // Makes a document's files be where the database says (created, moved, renamed, trashed or
  // restored); its content is written by `writeContents`. `prefetched`: the document as read
  // for the batch (null: none), else it is read here.
  private async placeDoc(
    id: string,
    folders: Set<string>,
    visiting: Set<string>,
    rescanned = false,
    prefetched?: Document | null,
  ): Promise<Placed | null> {
    if (visiting.has(id)) return null;
    visiting.add(id);
    const doc =
      prefetched !== undefined
        ? prefetched
        : ((await this.store.getDoc(id, { includeBody: false }))?.document ?? null);
    let entry = this.entries.get(id);

    if (!doc) {
      if (entry) await this.purgeEntry(entry);
      return null;
    }
    if (doc.workspaceId !== this.workspaceId) return null;

    // Another program moved or deleted the file and the watcher has not reported it yet: rescan
    // first so the change lands where the file is now. If the file is gone, the database's version
    // is written back as a new file rather than dropped.
    const movedElsewhere = async (lost: Entry) => {
      const lostKey = lost.key;
      await this.syncPaths([""], new Set([id]));
      if (!this.entries.has(id)) {
        const row = await this.store.getDoc(id, { includeBody: true });
        if (row) await this.recover(row, lostKey);
        return null;
      }
      visiting.delete(id);
      return this.placeDoc(id, folders, visiting, true);
    };
    if (entry && !entry.trashed && !rescanned && !(await this.present(entry))) {
      return movedElsewhere(entry);
    }

    if (doc.deletedAt) {
      if (!entry || entry.trashed) return null;
      // Trash the topmost document deleted together with this one; its folder carries the rest.
      let root = doc;
      for (let p = doc.parentId; p;) {
        const parent = await this.store.getDoc(p, { includeBody: false });
        if (!parent || parent.document.deletedAt !== doc.deletedAt) break;
        root = parent.document;
        p = parent.document.parentId;
      }
      const rootEntry = this.entries.get(root.id);
      if (rootEntry && !rootEntry.trashed) {
        if (!(await this.moveToTrash(rootEntry, root, folders, rescanned))) {
          await this.syncPaths([""], new Set([root.id]));
          visiting.delete(id);
          return this.placeDoc(id, folders, visiting, true);
        }
      }
      const outside = this.entries.get(id);
      if (outside && !outside.trashed) await this.moveToTrash(outside, doc, folders, true);
      return null;
    }

    // The parent's files first (a document created under a new document, a restore).
    let folder = "";
    if (doc.parentId) {
      let parent = this.entries.get(doc.parentId);
      if (!parent || parent.trashed) {
        await this.syncDocToDisk(doc.parentId, folders, visiting);
        parent = this.entries.get(doc.parentId);
      }
      if (!parent || parent.trashed)
        throw new Error(`Parent ${doc.parentId} of ${id} has no files`);
      folder = parent.key;
      // Writing this document's file makes the folder; the parent's next move must take it along.
      if (!parent.dir) {
        parent.dir = true;
        await this.persist([parent]);
      }
    }

    if (entry?.trashed) {
      entry = await this.restoreFromTrash(entry, doc, folder, folders);
      if (this.schemas.has(id)) this.baseDirty.set(id, undefined);
    }
    const created = !entry;
    // A database is a folder (rows and its .base file); it has a note only if given a body.
    const isDatabase = this.schemas.has(id);
    if (!entry) {
      const name = await this.freeName(folder, fileNameFor(doc.title), id);
      entry = {
        id,
        key: joinKey(folder, name),
        file: false,
        dir: false,
        hash: "",
        fmId: false,
        mtime: 0,
        size: 0,
        lca: null,
        trashed: false,
      };
      this.setEntry(entry);
    } else {
      const current = baseName(entry.key);
      if (parentKey(entry.key) !== folder || titleOf(current) !== doc.title) {
        const wanted = titleOf(current) === doc.title ? current : fileNameFor(doc.title);
        const target = joinKey(folder, await this.freeName(folder, wanted, id));
        // Not found where it was: another program moved the file since it was last looked for.
        // Not found by a scan of the whole folder either: it is gone, and written again below.
        if (
          target !== entry.key &&
          !(await this.relocate(entry, target, folders, { missing: rescanned }))
        ) {
          return movedElsewhere(entry);
        }
      }
    }
    folders.add(parentKey(entry.key));
    // The file name is the title: when the title could not be used as is (characters files cannot
    // hold, a name taken), the title follows the name so a rebuild gives the same title.
    const name = baseName(entry.key);
    if (titleOf(name) !== doc.title) await this.tidy("doc.rename", { id, title: titleOf(name) });
    if (created && isDatabase) {
      await this.files.mkdir(entry.key);
      entry.dir = true;
      if (!this.baseDirty.has(id)) this.baseDirty.set(id, undefined);
    }
    return { entry, created, isDatabase };
  }

  // Writes the content of placed documents: their rows read in one go after every move (moving
  // rewrites links in other documents), without bodies where only properties changed (the file
  // keeps its body), the files a few at a time, then what the database must learn from them.
  private async writeContents(placed: Placed[], propertiesOnly: ReadonlySet<string>) {
    if (!placed.length) return;
    const withBody = new Set(
      placed.filter((p) => !p.entry.file || !propertiesOnly.has(p.entry.id)).map((p) => p.entry.id),
    );
    const rows = await this.readRows(
      placed.map((p) => p.entry.id),
      withBody,
    );
    const written = await mapLimit(placed, WRITE_CONCURRENCY, async (p) => {
      const row = rows.get(p.entry.id);
      if (!row) return null;
      try {
        return await this.writeContent(p, row);
      } catch (error) {
        this.couldNotWrite(p.entry.id, error);
        return null;
      }
    });
    for (const w of written) {
      if (!w) continue;
      try {
        if (w.conflicts) await this.saveConflict(w.entry, w.source, w.conflicts);
        // Nothing but what the database holds went into the file: it needs no second look.
        await this.landed(w.entry, w.final, w.final === w.source && !w.external ? w.from : null, {
          lca: w.source,
        });
        // A document with a file has a body, if only an empty one (as a rebuild would read it).
        if (w.emptyBody) await this.tidy("doc.updateBody", { id: w.entry.id, markdown: "" });
        this.noteId(w.entry);
        this.persistLater(w.entry);
      } catch (error) {
        this.fail(error);
      }
    }
  }

  // The file of one placed document from its row. A folder without a note gets one only when it
  // has a body or properties.
  private async writeContent(
    { entry, created, isDatabase, tidies }: Placed,
    row: Row,
  ): Promise<Written | null> {
    let body = row.body === undefined ? undefined : (row.body?.markdown ?? null);
    const onDisk = entry.file ? await readFileState(this.files, filePath(entry.key)) : null;
    // Deleted by another program right after a sync peer wrote it: written again with that text.
    const ahead = onDisk === null && entry.file && entry.ahead !== undefined ? entry.ahead : null;
    const current = onDisk ?? (ahead === null ? null : { text: ahead, hash: await hashOf(ahead) });
    if (current && current.text === null) return null; // not UTF-8: never written
    if (tidies && entry.file && !current) {
      this.missing.add(entry.id);
      return null;
    }
    const content = current?.text != null ? readContent(current.text) : null;
    const properties = this.fileProperties(
      row.document.parentId,
      row.document.properties,
      content?.frontmatter,
    );
    const needsFile =
      (created && !isDatabase) ||
      entry.file ||
      (body !== undefined && body !== null && body !== "") ||
      Object.keys(properties).length > 0;
    if (!needsFile) {
      this.noteId(entry);
      this.persistLater(entry);
      return null;
    }
    if (body === undefined && current?.text == null) {
      // The file is gone after all: the new one gets the database's body.
      body = (await this.store.getDoc(entry.id, { includeBody: true }))?.body?.markdown ?? null;
    }
    let source: string;
    // What the database holds, as a file: without what another program did to it.
    let ours: string | null = null;
    let rebased: { base: string; disk: string } | null = null;
    if (current?.text != null && content) {
      const text = current.text;
      const eol = dominantEol(text);
      const nextBody = body == null ? content.body : fitBody(content.body, body, eol);
      const prefixWith = (values: Properties) => {
        const frontmatter = mergeFrontmatter(content.frontmatter, values);
        if (JSON.stringify(frontmatter) === JSON.stringify(content.frontmatter ?? {})) {
          return content.prefix;
        }
        try {
          return headFor(content.prefix, frontmatter, eol);
        } catch (error) {
          // Invalid YAML in the file: its frontmatter is left alone.
          this.onError(error);
          return content.prefix;
        }
      };
      // Another program changed the file too: its properties by key, only the body as text.
      const agreed =
        current.hash !== entry.hash && entry.lca !== null ? readContent(entry.lca) : null;
      const merged =
        agreed && !agreed.frontmatterError && !content.frontmatterError
          ? mergeProperties(agreed.properties, properties, content.properties)
          : null;
      const prefix = prefixWith(merged ?? properties);
      source = prefix + nextBody;
      if (agreed && merged) {
        rebased = { base: prefix + agreed.body, disk: prefix + content.body };
        ours = prefixWith(properties) + nextBody;
      }
    } else {
      // A new file. Documents Lydie creates carry their id (plan §3).
      const writeId = created && !Object.hasOwn(properties, "id");
      const frontmatter: Record<string, unknown> = writeId
        ? { id: entry.id, ...properties }
        : { ...properties };
      if (writeId) entry.fmId = true;
      // The folder format's writer (@lydie/contract), shared with workspace exports.
      const head = Object.keys(frontmatter).length ? frontmatterBlock(frontmatter) : "";
      source = head + (body ?? "");
    }
    if (ahead !== null) {
      const merged = merge3(rebased?.base ?? entry.lca ?? "", source, rebased?.disk ?? ahead);
      if (merged.clean) source = merged.text;
    }
    const wrote = await this.writeFile(entry, source, onDisk, { tidies, rebased });
    if (!wrote) {
      this.missing.add(entry.id);
      return null;
    }
    const { final, conflicts, external } = wrote;
    const from = { body, parentId: row.document.parentId, properties: row.document.properties };
    const emptyBody = body === null && created;
    return { entry, source: ours ?? source, final, conflicts, external, from, emptyBody };
  }

  private async present(entry: Entry): Promise<boolean> {
    if (entry.file) return exists(this.files, filePath(entry.key));
    return isDirectory(this.files, entry.key);
  }

  private async allPresent(key: string): Promise<boolean> {
    const found = await mapLimit(this.subtree(key), 32, (e) => this.present(e));
    return found.every(Boolean);
  }

  // Writes the database's version of a document whose file another program deleted while an
  // operation changed it, and indexes it as a new document.
  private async recover(
    row: { document: Document; body: { markdown: string } | null },
    key: string,
  ) {
    if (row.document.deletedAt || row.body === null) return;
    const folder = this.entryAt(parentKey(key)) || parentKey(key) === "" ? parentKey(key) : "";
    const name = await this.freeName(folder, baseName(key), "");
    const target = joinKey(folder, name);
    const head = Object.keys(row.document.properties).length
      ? headFor("", row.document.properties, "\n")
      : "";
    await this.files.write(filePath(target), head + row.body.markdown);
    await this.syncPaths([target]);
  }

  // A file name in `folder` for document `selfId`, free both in the index and on disk.
  private async freeName(folder: string, wanted: string, selfId: string): Promise<string> {
    const self = this.entries.get(selfId);
    const taken = this.childrenOf(folder)
      .filter((e) => e.id !== selfId)
      .map((e) => baseName(e.key));
    for (;;) {
      const name = uniqueName(wanted, taken);
      const key = joinKey(folder, name);
      const isSelf = self !== undefined && self.key.toLowerCase() === key.toLowerCase();
      if (
        isSelf ||
        !((await exists(this.files, filePath(key))) || (await exists(this.files, key)))
      ) {
        return name;
      }
      taken.push(name);
    }
  }

  // Writes a document's file and brings the database to what landed (see writeFile).
  private async writeDocument(entry: Entry, source: string, state: FileRead | null) {
    const agreed = { lca: entry.lca, hash: entry.hash };
    const wrote = await this.writeFile(entry, source, state, { tidies: true });
    if (!wrote) return;
    const { final, conflicts } = wrote;
    if (conflicts) await this.saveConflict(entry, source, conflicts);
    await this.landed(entry, final, null, agreed);
  }

  // Writes a document's file (`state`: what is on disk now), unless another program changed it
  // since the bridge last saw it: then the change is merged three ways (base: the last agreed
  // text). A true conflict keeps the disk version in the file; the caller saves this version next
  // to it as `<name>.conflict-<time>.md` (`conflicts`). `external`: the file had changed.
  // `rebased`: the agreed and the disk's text to merge with instead, with what `source` took from
  // the disk already in both. `tidies`: null when the file is gone by then (see Placed).
  private async writeFile(
    entry: Entry,
    source: string,
    seen: FileRead | null,
    {
      tidies = false,
      rebased = null,
    }: { tidies?: boolean | undefined; rebased?: { base: string; disk: string } | null } = {},
  ) {
    const path = filePath(entry.key);
    for (let state = seen, attempt = 0; ; attempt++) {
      const written = await this.tryWriteFile(
        entry,
        path,
        source,
        state,
        attempt,
        attempt === 0 ? rebased : null,
      );
      if (written) return written;
      state = await readFileState(this.files, path);
      if (tidies && seen && !state) return null;
    }
  }

  // Null when another program changed the file after `state` was read.
  private async tryWriteFile(
    entry: Entry,
    path: string,
    source: string,
    state: FileRead | null,
    attempt: number,
    rebased: { base: string; disk: string } | null,
  ) {
    let final = source;
    let conflicts: TextConflict[] | null = null;
    const current = state?.text ?? null;
    if (state && current !== null && state.hash !== entry.hash && current !== source) {
      const merged = merge3(rebased?.base ?? entry.lca ?? "", source, rebased?.disk ?? current);
      if (merged.clean) {
        final = merged.text;
      } else {
        final = current;
        conflicts = merged.conflicts;
      }
    }
    const external = state !== null && state.hash !== entry.hash;
    if (current !== final) {
      // The bytes written are the text's UTF-8, so its hash is theirs: no reading back.
      const hash = await hashOf(final);
      const written =
        attempt < 10
          ? await writeIfUnchanged(this.files, path, final, state)
          : await this.files.write(path, final);
      if (!written) return null;
      const { mtime, size, id } = written;
      entry.hash = hash;
      entry.mtime = mtime;
      entry.size = size;
      entry.fileId = id;
    } else if (state) {
      entry.hash = state.hash;
      entry.mtime = state.mtime;
      entry.size = state.size;
      entry.fileId = state.id;
    }
    entry.file = true;
    entry.lca = final;
    entry.seen = undefined;
    entry.ahead = undefined;
    return { final, conflicts, external };
  }

  // The database follows what landed on disk (a merge, or line endings fitted to the file).
  // `from`: the database state the file was written from, when nothing else went into it; then
  // the database is read only if the file holds something else. `agreed`: the file text the
  // database stood for before this write (`hash` of `lca` unless given).
  private async landed(
    entry: Entry,
    final: string,
    from: Written["from"] | null,
    agreed: { lca: string | null; hash?: string },
  ) {
    const landed = readContent(final);
    const same =
      from !== null &&
      (from.body === undefined || from.body === landed.body) &&
      JSON.stringify(from.properties) ===
        JSON.stringify(this.dbProperties(from.parentId, landed, from.properties));
    if (!same) {
      const row = await this.store.getDoc(entry.id, { includeBody: true });
      if (row) {
        const { document } = row;
        if (
          row.body?.markdown !== landed.body ||
          JSON.stringify(document.properties) !==
            JSON.stringify(this.dbProperties(document.parentId, landed, document.properties))
        ) {
          // An operation that committed after this write read the database is not in `final`, and
          // writing `final` back would undo it. Its own write comes next: it merges the file with
          // it three ways from `agreed`, and brings the database to the result.
          const ran = await this.unlessPending(
            [entry.id],
            async (exec) => {
              await this.applyContent(
                entry.id,
                document,
                row.body?.markdown ?? null,
                landed,
                undefined,
                exec,
                true,
              );
            },
            this.writing ?? undefined,
            from !== null,
          );
          if (!ran) {
            entry.hash = agreed.hash ?? (agreed.lca === null ? "" : await hashOf(agreed.lca));
            entry.lca = agreed.lca;
            entry.seen = await hashOf(final);
            // Read again on the next open if that write never happens: the folder wins.
            entry.mtime = 0;
            return;
          }
        }
        if (this.staleLinks(document.parentId, landed, document.properties)) {
          await this.writeContents(
            [{ entry, created: false, isDatabase: this.schemas.has(entry.id), tidies: true }],
            new Set([entry.id]),
          );
          return;
        }
      }
    }
    await this.notifySession(entry.id, final);
  }

  // Entries whose file_index rows are written at the end of the batch, in one transaction.
  private persistLater(entry: Entry): void {
    this.unpersisted.add(entry);
  }

  private async persistDeferred(): Promise<void> {
    const entries = [...this.unpersisted].filter((e) => this.entries.get(e.id) === e);
    this.unpersisted.clear();
    if (entries.length) await this.persist(entries);
  }

  private async saveConflict(
    entry: Entry,
    ours: string,
    conflicts: TextConflict[],
  ): Promise<string | null> {
    const at = new Date().toISOString();
    const stamp = at.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const folder = entry.trashed ? "" : parentKey(entry.key);
    const name = await this.freeName(folder, `${baseName(entry.key)}.conflict-${stamp}`, "");
    const key = joinKey(folder, name);
    await this.files.write(filePath(key), ours);
    // Index the copy now (the watcher would see it as a new file anyway).
    const state = await readFileState(this.files, filePath(key));
    let conflictId: string | null = null;
    if (state?.text != null) {
      const content = readContent(state.text);
      conflictId = assignId(this.workspaceId, key, content.id, this.meta.files.ids, (x) =>
        this.entries.has(x),
      );
      const copy: Entry = {
        id: conflictId,
        key,
        file: true,
        dir: false,
        hash: state.hash,
        fmId: content.id === conflictId,
        mtime: state.mtime,
        size: state.size,
        ...(state.id !== undefined ? { fileId: state.id } : {}),
        lca: state.text,
        trashed: false,
      };
      this.setEntry(copy);
      const parentId = this.entryAt(folder)?.id ?? null;
      await this.exec("doc.create", {
        workspaceId: this.workspaceId,
        id: conflictId,
        parentId,
        title: titleOf(name),
        properties: this.dbProperties(parentId, content),
        markdown: content.body,
        ...(entry.trashed ? {} : { afterId: entry.id }),
      });
      this.noteId(copy);
      await this.persist([copy]);
    }
    const conflict: FileConflict = {
      id: entry.id,
      path: filePath(entry.key),
      conflictPath: filePath(key),
      conflictId,
      conflicts,
      at,
    };
    await this.store.conflicts.set({
      id: entry.id,
      workspaceId: this.workspaceId,
      kind: "file",
      details: conflict,
      detectedAt: at,
    });
    for (const session of this.sessions.get(entry.id) ?? []) session.handle.onConflict?.(conflict);
    for (const listener of this.conflictListeners) listener(conflict);
    return conflictId;
  }

  // Moves what a document has on disk. False when it is not there and may not be `missing`: then
  // nothing was changed. A folder that is gone while the note was there is looked for afterwards.
  private async moveFiles(
    entry: Entry,
    from: string,
    target: string,
    missing = false,
  ): Promise<boolean> {
    const moved = entry.file && (await this.files.move(filePath(from), filePath(target)));
    if (entry.file && !moved && !missing) return false;
    if (entry.dir && !(await this.files.move(from, target))) {
      if (!moved && !missing) return false;
      entry.dir = false;
      void this.queue.run(() => this.syncPaths([""])).catch((error: unknown) => this.fail(error));
    }
    return true;
  }

  // Moves a document's file and folder to `target` and, with `derive`, rewrites links that pointed
  // at the old paths. False when another program moved them first, unless they may be `missing`.
  private async relocate(
    entry: Entry,
    target: string,
    folders: Set<string>,
    { derive = true, missing = false }: { derive?: boolean; missing?: boolean } = {},
  ): Promise<boolean> {
    const from = entry.key;
    const oldFolder = parentKey(from);
    if (!(await this.moveFiles(entry, from, target, missing))) return false;
    if (entry.dir) this.findFilesLater();
    const moved = this.rekey(from, target);
    const oldKeys = new Map(moved.map((e) => [e.id, rebase(e.key, target, from)]));
    for (const e of moved) this.noteId(e, oldKeys.get(e.id));
    await this.persist(moved);
    folders.add(oldFolder);
    await this.cleanupFolder(oldFolder);
    // Rows first: their relation links are written from ids, so the body links rewritten next
    // never decide what a relation points at.
    if (derive) {
      await this.relinkRows(new Set(moved.map((e) => e.id)));
      await this.rewriteLinksTo(
        moved.map((e) => e.id),
        oldKeys,
      );
    }
    // Moved databases: their .base file takes the folder's new name and membership filter.
    for (const e of moved) {
      if (!this.schemas.has(e.id)) continue;
      const adopted = this.basePaths.has(e.id);
      this.baseDirty.set(e.id, adopted ? undefined : baseFileFor(oldKeys.get(e.id)!));
    }
    // Rows whose values were links to nothing may name the new path (Obsidian's rules).
    if (derive) await this.resolveRowLinks(moved);
    return true;
  }

  // After moves found on disk (another program, or while closed): Lydie keeps the ids, so it
  // writes the paths, where Obsidian would leave such links broken.
  private async relinkMoved(moved: readonly Entry[]): Promise<void> {
    if (moved.length === 0) return;
    const ids = new Set<string>();
    for (const m of moved) for (const e of this.subtree(m.key)) ids.add(e.id);
    try {
      await this.relinkRows(ids);
    } catch (error) {
      this.onError(error);
    }
    await this.persistDeferred();
  }

  // Relation and file values are ids in the database and `[[path]]` links in row files: the rows
  // whose values point at `ids` (moved rows among them) get their links written again from the
  // ids, naming where those documents are now. Only their frontmatter changes.
  private async relinkRows(ids: ReadonlySet<string>): Promise<void> {
    if (ids.size === 0) return;
    const placed: Placed[] = [];
    for (const rowId of await this.rowsReferencing(ids)) {
      const entry = this.entries.get(rowId);
      if (!entry || entry.trashed || this.syncPeer?.mayEdit?.(rowId) === false) continue;
      placed.push({ entry, created: false, isDatabase: this.schemas.has(rowId), tidies: true });
    }
    await this.writeContents(placed, new Set(placed.map((p) => p.entry.id)));
  }

  // A note's folder that lost its last child goes away (a folder without a note is a document and
  // stays).
  private async cleanupFolder(folder: string): Promise<void> {
    const owner = this.entryAt(folder);
    if (!owner || !owner.dir || !owner.file) return;
    if (this.childrenOf(folder).length > 0) return;
    if (await this.files.removeIfEmpty(folder)) {
      owner.dir = false;
      await this.persist([owner]);
    }
  }

  // False when another program moved one of the files first. With a sync peer that is asked of
  // everything in the folder: a note moved out of it would be taken for a new document with the
  // same text.
  private async moveToTrash(
    entry: Entry,
    doc: Document,
    folders: Set<string>,
    missing = false,
  ): Promise<boolean> {
    const from = entry.key;
    const trashFolder = parentKey(from) === "" ? TRASH_DIR : joinKey(TRASH_DIR, parentKey(from));
    const target = await this.freeTrashKey(trashFolder, baseName(from));
    if (!missing && this.syncPeer && !(await this.allPresent(from))) return false;
    if (!(await this.moveFiles(entry, from, target, missing))) return false;
    if (missing && entry.lca !== null && !(await exists(this.files, filePath(target)))) {
      await this.files.write(filePath(target), entry.lca);
    }
    if (entry.dir) this.findFilesLater();
    const moved = this.rekey(from, target);
    const deletedAt = doc.deletedAt!;
    for (const e of moved) {
      const oldKey = rebase(e.key, target, from);
      if (this.meta.files.ids[oldKey] === e.id) delete this.meta.files.ids[oldKey];
      const record = this.meta.files.trash[e.id];
      const d =
        e.id === doc.id ? doc : (await this.store.getDoc(e.id, { includeBody: false }))?.document;
      this.meta.files.trash[e.id] = {
        ...record,
        key: e.key,
        title: d?.title ?? titleOf(baseName(oldKey)),
        deletedAt: d?.deletedAt ?? deletedAt,
        ...(e.id === doc.id ? { parentId: doc.parentId, sortKey: doc.sortKey } : {}),
      };
      this.endSessions(e.id);
    }
    if (this.syncPeer) {
      await this.absorbTrashed(moved);
      if (entry.dir) await this.adoptTrashed(target, doc);
    }
    await this.persist(moved);
    folders.add(parentKey(from));
    await this.cleanupFolder(parentKey(from));
    return true;
  }

  private async freeTrashKey(folder: string, wanted: string): Promise<string> {
    let key = joinKey(folder, wanted);
    for (
      let i = 1;
      (await exists(this.files, filePath(key))) || (await exists(this.files, key));
      i++
    ) {
      key = joinKey(folder, `${wanted} ${i}`);
    }
    return key;
  }

  private async restoreFromTrash(
    entry: Entry,
    doc: Document,
    folder: string,
    folders: Set<string>,
    derive = true,
  ): Promise<Entry> {
    const from = entry.key;
    const name = await this.freeName(folder, fileNameFor(doc.title), entry.id);
    const target = joinKey(folder, name);
    if (entry.file) await this.files.move(filePath(from), filePath(target));
    if (entry.dir) {
      await this.files.move(from, target);
      this.findFilesLater();
    }
    const moved = this.rekey(from, target);
    for (const e of moved) {
      delete this.meta.files.trash[e.id];
      this.noteId(e);
      // The file names the folder, which may have moved meanwhile.
      if (this.schemas.has(e.id)) this.baseDirty.set(e.id, undefined);
    }
    // Restored together: the subtree's other documents are live again too (and stay in it).
    await this.persist(moved);
    folders.add(folder);
    await this.removeEmptyTrashFolders(parentKey(from));
    // Rows written meanwhile name it by id; it may also come back under another name.
    if (derive) await this.relinkRows(new Set(moved.map((e) => e.id)));
    return entry;
  }

  private async removeEmptyTrashFolders(key: string): Promise<void> {
    for (let k = key; isTrashKey(k) && k !== TRASH_DIR; k = parentKey(k)) {
      // A trashed document that is only a folder is still in the trash when nothing is in it.
      if (this.entryAt(k)?.file === false) break;
      if (!(await this.files.removeIfEmpty(k))) break;
    }
  }

  private async purgeEntry(entry: Entry): Promise<void> {
    const affected = this.subtree(entry.key);
    if (entry.trashed) {
      await this.files.remove(filePath(entry.key));
      if (entry.dir) await this.files.remove(entry.key, { recursive: true });
      await this.removeEmptyTrashFolders(parentKey(entry.key));
    }
    for (const e of affected) {
      delete this.meta.files.trash[e.id];
      this.dropEntry(e.id);
      this.endSessions(e.id);
    }
    await this.forget(affected.map((e) => e.id));
  }

  // Records manual order for a folder when the database's sibling order is not the default one.
  private async syncOrder(folder: string): Promise<void> {
    const owner = folder === "" ? null : this.entryAt(folder);
    if (folder !== "" && (!owner || owner.trashed)) {
      delete this.meta.files.order[folder];
      return;
    }
    const children = await this.store.ports.db.read((tx) =>
      tx.docs.children(this.workspaceId, owner?.id ?? null),
    );
    const names = children
      .map((d) => this.entries.get(d.id))
      .filter((e): e is Entry => !!e && !e.trashed)
      .map((e) => baseName(e.key));
    const sorted = [...names].sort(compareNames);
    if (names.every((n, i) => n === sorted[i])) delete this.meta.files.order[folder];
    else this.meta.files.order[folder] = names;
  }

  // Rewrites links in other files (and relative links inside moved files) after documents moved,
  // touching only the link bytes (@lydie/markdown's rewriteLinks), as Obsidian does on rename.
  private async rewriteLinksTo(movedIds: string[], oldKeys: Map<string, string>): Promise<void> {
    const moved = new Set(movedIds);
    const sources = new Set<string>(movedIds);
    for (const id of movedIds) {
      for (const b of await this.store.backlinks(id)) sources.add(b.source.id);
    }
    for (const sourceId of sources) {
      const entry = this.entries.get(sourceId);
      if (!entry || entry.trashed || !entry.file) continue;
      if (this.syncPeer?.mayEdit?.(sourceId) === false) continue;
      const links = await this.store.ports.db.read(
        async (tx) => (await tx.links.from?.(sourceId)) ?? [],
      );
      const targets = new Map<string, string>();
      for (const l of links)
        if (l.targetId) targets.set(`${l.syntax}\u0000${l.targetRef}`, l.targetId);
      const state = await readFileState(this.files, filePath(entry.key));
      if (!state?.text) continue;
      const sourceMoved = moved.has(sourceId);
      // Rewritten links (syntax and new text) and the documents they point at.
      const rewritten = new Map<string, string>();
      const next = rewriteLinks(state.text, (link) => {
        const syntax = link.kind === "wikilink" || link.kind === "embed" ? "wikilink" : "markdown";
        const targetId = targets.get(`${syntax}\u0000${link.target.trim()}`);
        if (!targetId) return undefined;
        const targetEntry = this.entries.get(targetId);
        if (!targetEntry || targetEntry.trashed) return undefined;
        // An embed of a database by a file kept elsewhere names that file, which did not move.
        if (this.basePaths.has(targetId) && /\.base$/i.test(link.target.trim())) return undefined;
        const relative = syntax === "markdown" && /^\.\.?\//.test(link.target);
        if (!moved.has(targetId) && !(sourceMoved && relative)) return undefined;
        const ref = newLinkTarget(
          link.target,
          syntax,
          entry.key,
          targetEntry.key,
          oldKeys.get(targetId),
        );
        if (ref !== undefined) rewritten.set(`${syntax}\u0000${ref.trim()}`, targetId);
        return ref;
      });
      if (next === state.text) continue;
      // Also brings the database to the rewritten text.
      await this.writeDocument(entry, next, state);
      await this.keepTargets(sourceId, rewritten);
      this.persistLater(entry);
    }
  }

  // Rewritten links name where their targets' files are now. While a later rename of a target is
  // still to be written (a burst of renames: typing a title), its title already says otherwise and
  // they resolved to nothing; then the next move would not find them. They keep pointing at what
  // they pointed at before, as links whose text did not change do (the runtime keeps those).
  private async keepTargets(sourceId: string, rewritten: ReadonlyMap<string, string>) {
    if (!rewritten.size) return;
    const target = (l: LinkRow) =>
      l.targetId === null && !l.sourceProperty
        ? rewritten.get(`${l.syntax}\u0000${l.targetRef}`)
        : undefined;
    const links = await this.store.ports.db.read(
      async (tx) => (await tx.links.from?.(sourceId)) ?? [],
    );
    if (!links.some(target)) return;
    await this.store.ports.db.write(async (tx) => {
      const rows = (await tx.links.from?.(sourceId)) ?? [];
      await tx.links.replaceFrom(
        sourceId,
        rows.map((l) => ({ ...l, targetId: target(l) ?? l.targetId })),
      );
    });
  }

  // ---- A sync peer (peer.ts)

  // One sync peer at a time. `onSettled` hears which documents' files, places or definitions the
  // bridge has just brought in step, whoever changed them (the peer too), while it still holds
  // the queue. While one is attached every note has its `id:`, and a file that names a document is
  // that document also where its folder stayed behind (`splitNotes`).
  attachPeer(
    onSettled: PeerHooks["onSettled"],
    options: Omit<PeerHooks, "onSettled"> = {},
  ): AttachedPeer {
    if (this.syncPeer) throw new Error("A sync peer is attached already");
    const hooks = { onSettled, ...options };
    this.syncPeer = hooks;
    return {
      run: (task) => this.runPeer(task),
      detach: () => {
        if (this.syncPeer === hooks) this.syncPeer = null;
      },
    };
  }

  private async runPeer<T>(task: (folder: PeerFolder) => Promise<T>): Promise<T> {
    return this.queue.run(async () => {
      if (this.closed || !this.indexed) throw new Error("The folder is not open");
      if (this.unwritten.size > 0) {
        const ids = [...this.unwritten.keys()];
        this.unwritten.clear();
        await this.writeEvents([], ids);
      }
      try {
        return await task({
          read: (ids) => this.readForPeer(ids),
          apply: (documents) => this.applyRemote(documents),
          setOrder: (documents) => this.setOrder(documents),
          keepConflict: async (id, text, conflicts) => {
            const entry = this.entries.get(id);
            return entry ? this.saveConflict(entry, text, conflicts) : null;
          },
        });
      } finally {
        await this.persistDeferred();
        await this.meta.flush();
      }
    });
  }

  private async setOrder(wanted: Iterable<{ id: string; sortKey: string }>): Promise<void> {
    const keys = new Map([...wanted].map((d) => [d.id, d.sortKey]));
    if (keys.size === 0) return;
    await this.store.ports.db.write(async (tx) => {
      for (const doc of await tx.docs.tree(this.workspaceId, { includeDeleted: true })) {
        const sortKey = keys.get(doc.id);
        if (sortKey === undefined || sortKey === doc.sortKey || this.isPending(doc.id)) continue;
        await tx.docs.update(doc.id, { sortKey });
      }
    });
  }

  private async readForPeer(wanted?: Iterable<string>): Promise<PeerRead> {
    const ids = wanted ? [...new Set(wanted)] : [...this.entries.keys()];
    const rows = wanted
      ? await this.readRows(ids)
      : new Map(
          (
            await this.store.ports.db.read((tx) =>
              tx.docs.tree(this.workspaceId, { includeDeleted: true }),
            )
          ).map((document) => [document.id, { document }]),
        );
    const databases = await this.store.ports.db.read(
      async (tx) => (await tx.databases?.list(this.workspaceId)) ?? [],
    );
    const collections = new Set(databases.filter((d) => !d.deletedAt).map((d) => d.id));
    const documents: PeerRead["documents"] = new Map();
    const busy: string[] = [];
    const stuck: string[] = [];
    for (const id of ids) {
      const entry = this.entries.get(id);
      const doc = rows.get(id)?.document;
      const definition =
        entry && !entry.trashed && collections.has(id) ? await this.databaseDef(id) : null;
      if (this.pending.has(id) || this.pendingBases.has(id)) {
        busy.push(id);
        continue;
      }
      if (this.unwritten.has(id)) stuck.push(id);
      if (!entry || !doc || this.unwritten.has(id)) continue;
      documents.set(id, {
        id,
        parentId: doc.parentId,
        title: doc.title,
        sortKey: doc.sortKey,
        trashed: entry.trashed,
        text: textOf(entry),
        ...(entry.trashed ? {} : { database: definition && definitionInput(definition) }),
      });
    }
    return { documents, busy, stuck };
  }

  // Whether another program changed the files of these documents since the bridge last looked.
  private async changedOutside(wanted: readonly PeerDocument[]): Promise<boolean> {
    for (const { id } of wanted) {
      const entry = this.entries.get(id);
      if (!entry || entry.trashed) continue;
      const file = await this.files.stat(filePath(entry.key));
      if (!isAsSeen(file, entry.file ? entry : null)) return true;
      if (entry.dir && !(await isDirectory(this.files, entry.key))) return true;
    }
    return false;
  }

  private async applyRemote(asked: readonly PeerDocument[]): Promise<PeerResult> {
    const ids = asked.map((d) => d.id);
    const parents = asked.flatMap((d) => (d.parentId === null || d.trashed ? [] : [d.parentId]));
    const landed = new Map<string, Landed>();
    const involved = [...ids, ...parents];
    if (involved.some((id) => this.pending.has(id))) return { status: "busy", landed };
    if (involved.some((id) => this.unwritten.has(id))) return { status: "applied", landed };
    if (await this.changedOutside(asked)) {
      await this.syncPaths([""]);
      return { status: "changed", landed };
    }
    const depth = (d: PeerDocument) => this.entries.get(d.id)?.key.split("/").length ?? 0;
    const live = asked.filter((d) => !d.trashed);
    // A folder is trashed with what is in it, so the topmost first.
    const trash = asked.filter((d) => d.trashed).sort((a, b) => depth(a) - depth(b));

    // Files before the database: text that reached the database and not the file would be taken
    // for an operation's, and shared as this device's own edit.
    const before = new Map<string, Entry>();
    const changed = new Set<string>();
    const inTrash = new Set(ids.filter((id) => this.entries.get(id)?.trashed));
    let ran: boolean;
    try {
      for (const d of asked) {
        const entry = this.entries.get(d.id);
        if (!entry || d.text === textOf(entry)) continue;
        changed.add(d.id);
        // No rescan looks into the trash: what is there is written when nothing can fail any more.
        if (entry.trashed) continue;
        const was = { ...entry };
        if (!(await this.writeRemote(entry, d.text))) {
          await this.revertRemote(before);
          return { status: "changed", landed };
        }
        before.set(d.id, was);
        landed.set(d.id, { place: false, text: true, title: d.title });
      }
      for (const d of live) if (d.database) this.schemas.set(d.id, schemaOf(d.id, d.database));
      ran = await this.remoteToDatabase(live, trash, involved, changed);
    } catch (error) {
      this.onError(error);
      await this.revertRemote(before);
      return { status: "applied", landed };
    }
    for (const d of live) if (d.database !== undefined) await this.loadSchema(d.id);
    if (!ran) {
      await this.revertRemote(before);
      return { status: "busy", landed };
    }

    const alive = new Set(live.map((d) => d.id));
    const restored = live.filter((d) => inTrash.has(d.id)).map((d) => d.id);
    const failed = new Set<string>();
    // Another program was at a live document's files first: nothing is trashed on top of that.
    let interrupted = false;
    const folders = new Set<string>();
    const arrived: Entry[] = [];
    const attempt = async (d: PeerDocument, run: () => Promise<string | null>) => {
      try {
        const title = await run();
        if (title !== null) {
          landed.set(d.id, { place: true, text: true, title });
          return;
        }
      } catch (error) {
        this.onError(error);
      }
      failed.add(d.id);
      interrupted = true;
    };
    for (const d of live) {
      await attempt(d, async () => {
        const known = this.entries.get(d.id)?.key;
        const entry = await this.placeRemote(d, folders, failed);
        if (!entry) return null;
        if (entry.key !== known) arrived.push(entry);
        // One that is new here or was in the trash: the others' text is written.
        if (
          !(await this.writeRemote(entry, d.text)) &&
          (known === undefined || changed.has(d.id))
        ) {
          if (known === undefined) this.dropEntry(d.id);
          return null;
        }
        this.noteId(entry);
        this.persistLater(entry);
        if (d.database !== undefined && !this.baseDirty.has(d.id))
          this.baseDirty.set(d.id, undefined);
        const title = titleOf(baseName(entry.key));
        if (title !== d.title) {
          await this.unlessPending([d.id], async (exec) => {
            await exec("doc.rename", { id: d.id, title });
          });
        }
        return title;
      });
    }
    // A folder brings what is in it back from the trash; what stays trashed returns there.
    for (const id of restored) {
      const key = this.entries.get(id)?.key;
      if (key === undefined) continue;
      const inside = this.subtree(key).sort((a, b) => a.key.length - b.key.length);
      for (const entry of inside) {
        if (entry.trashed || alive.has(entry.id)) continue;
        const doc = (await this.store.getDoc(entry.id, { includeBody: false }))?.document;
        if (doc?.deletedAt) await this.moveToTrash(entry, doc, folders);
      }
    }
    for (const d of trash) {
      if (interrupted) {
        failed.add(d.id);
        continue;
      }
      await attempt(d, async () => {
        const doc = (await this.store.getDoc(d.id, { includeBody: false }))?.document;
        if (!doc) return null;
        const entry = this.entries.get(d.id);
        if (!entry) await this.createInTrash(d, doc);
        else if (inTrash.has(d.id)) {
          if (!changed.has(d.id)) return d.title;
          const was = { ...entry };
          if (!(await this.writeRemote(entry, d.text))) return null;
          // Restored meanwhile: that operation's write merges what it had with this text.
          if (!(await this.trashedToDatabase(entry))) revertEntry(entry, was);
          this.persistLater(entry);
        } else {
          if (!entry.trashed && doc.deletedAt && !(await this.moveToTrash(entry, doc, folders))) {
            return null;
          }
          this.persistLater(entry);
        }
        return d.title;
      });
    }

    if (failed.size > 0) {
      await this.syncPaths([""]);
      for (const id of failed) await this.followFolder(id);
      this.settled([...failed]);
    }
    for (const folder of folders) await this.syncOrder(folder);
    await this.flushBases();
    if (arrived.length) await this.resolveRowLinks(arrived);
    for (const id of ids) this.synced.delete(id);
    await this.flushSynced();
    return { status: "applied", landed };
  }

  // The files hold remote text the database did not take. Where an operation is ahead of it, its
  // write merges the two from what they last agreed on; the rest is read as any changed file.
  private async revertRemote(before: ReadonlyMap<string, Entry>): Promise<void> {
    for (const [id, was] of before) {
      const entry = this.entries.get(id);
      if (!entry) continue;
      revertEntry(entry, was);
    }
    await this.syncPaths([""]);
  }

  // The documents as given, in one transaction as the bridge, or not at all when an operation's
  // change to one of them is not written yet.
  private async remoteToDatabase(
    live: readonly PeerDocument[],
    trash: readonly PeerDocument[],
    ids: readonly string[],
    // Those whose text differs from what the database holds.
    changed: ReadonlySet<string>,
  ): Promise<boolean> {
    const rows = await this.readRows(ids, new Set(ids));
    const { definitions, together } = await this.store.ports.db.read(async (tx) => {
      const definitions = new Map<string, boolean>();
      const together = new Map<string, string[]>();
      for (const d of live) {
        const database = await tx.databases?.get(d.id);
        if (database) definitions.set(d.id, !database.deletedAt);
        const doc = rows.get(d.id)?.document;
        if (!doc?.deletedAt) continue;
        const inside = await tx.docs.descendants(d.id);
        together.set(
          d.id,
          inside.filter((x) => x.deletedAt === doc.deletedAt).map((x) => x.id),
        );
      }
      return { definitions, together };
    });
    const alive = new Set(live.map((d) => d.id));

    const write = async (exec: Exec, d: PeerDocument, parentId: string | null) => {
      const row = rows.get(d.id)!;
      const body = row.body?.markdown ?? null;
      const content = readContent(d.text ?? "");
      const document = { ...row.document, parentId };
      const kept = d.text === null && body === null ? "" : body;
      await this.applyContent(d.id, document, kept, content, undefined, exec, true);
    };
    const create = async (exec: Exec, d: PeerDocument, parentId: string | null) => {
      const content = readContent(d.text ?? "");
      await exec("doc.create", {
        workspaceId: this.workspaceId,
        id: d.id,
        parentId,
        title: d.title,
        sortKey: d.sortKey,
        properties: this.dbProperties(parentId, content),
        ...(d.text !== null ? { markdown: content.body } : {}),
      });
    };

    return this.unlessPending(ids, async (exec, check) => {
      if (ids.some((id) => this.pendingBases.has(id))) throw PENDING;
      const back = new Set<string>();
      for (const d of live) {
        const doc = rows.get(d.id)?.document;
        if (!doc) await create(exec, d, d.parentId);
        else {
          if (doc.deletedAt && !back.has(d.id)) {
            await exec("doc.restore", { id: d.id });
            for (const id of [d.id, ...(together.get(d.id) ?? [])]) back.add(id);
          }
          if (doc.deletedAt || doc.parentId !== d.parentId || doc.sortKey !== d.sortKey) {
            await exec("doc.move", { id: d.id, parentId: d.parentId, sortKey: d.sortKey });
          }
          if (doc.title !== d.title) await exec("doc.rename", { id: d.id, title: d.title });
        }
        if (d.database !== undefined) await this.defineRemote(exec, d, definitions.get(d.id));
        if (doc && changed.has(d.id)) await write(exec, d, d.parentId);
      }
      for (const d of trash) {
        const doc = rows.get(d.id)?.document;
        if (doc?.deletedAt) continue;
        if (doc) {
          if (changed.has(d.id)) await write(exec, d, doc.parentId);
        } else {
          const parent = d.parentId === null ? undefined : this.entries.get(d.parentId);
          await create(exec, d, parent && !parent.trashed ? parent.id : null);
        }
      }
      for (const { id } of trash) {
        if (rows.get(id)?.document.deletedAt) continue;
        const { deletedIds } = (await exec("doc.delete", { id })) as { deletedIds: string[] };
        check(deletedIds);
      }
      // Restoring brings back what was trashed together; only what was asked for stays.
      for (const id of back) if (!alive.has(id)) await exec("doc.delete", { id });
    });
  }

  // Brings the database to the file of a document in the trash, directly: operations change live
  // documents only. False when it was restored meanwhile.
  private async trashedToDatabase(entry: Entry): Promise<boolean> {
    const { id } = entry;
    const content = readContent(entry.lca ?? "");
    const x = extractBody(content.body);
    return this.store.ports.db.write(async (tx) => {
      const doc = await tx.docs.get(id);
      const ahead = (this.pending.get(id) ?? 0) > (this.writing?.get(id) ?? 0);
      if (!doc?.deletedAt || ahead || this.unwritten.has(id)) return false;
      const properties = this.dbProperties(doc.parentId, content, doc.properties);
      const updatedAt = new Date().toISOString();
      await tx.docs.update(id, { properties, updatedAt, updatedBy: BRIDGE_REF });
      const body = { markdown: content.body, version: bodyVersion(content.body) };
      await tx.bodies.put(id, doc.workspaceId, body, updatedAt);
      const links = await propertyLinkRows(tx, { ...doc, properties });
      for (const link of x.links) {
        links.push(linkRow(doc, link, await resolveLink(tx, doc, link), null));
      }
      await tx.links.replaceFrom(id, links);
      await tx.blocks?.replaceFor(
        id,
        doc.workspaceId,
        x.blocks.map((b) => ({
          docId: id,
          blockId: b.id,
          type: b.type,
          text: b.text,
          order: b.order,
        })),
      );
      return true;
    });
  }

  // A file another program moved in the moment its folder was trashed goes there too.
  private async fetchMoved(entry: Entry): Promise<boolean> {
    for (const found of (await scan(this.files, "", { excluded: this.excluded })).values()) {
      if (!found.file || this.entryAt(found.key)?.file) continue;
      const text = await this.readText(filePath(found.key));
      if (text === null || readContent(text).id !== entry.id) continue;
      return this.files.move(filePath(found.key), filePath(entry.key));
    }
    return false;
  }

  // Notes in a trashed folder the bridge had not seen there yet. A new one is trashed like the rest
  // of it; one another program had just moved in goes back to where it was.
  private async adoptTrashed(key: string, root: Document): Promise<void> {
    for (const found of (await scan(this.files, key, { excluded: () => false })).values()) {
      if (!found.file || this.entryAt(found.key)?.file) continue;
      const state = await readFileState(this.files, filePath(found.key));
      if (state?.text == null || this.entryAt(found.key)) continue;
      const content = readContent(state.text);
      const known = content.id === null ? undefined : this.entries.get(content.id);
      if (known?.file && !known.trashed && !(await this.present(known))) {
        await this.files.move(filePath(found.key), filePath(known.key));
        continue;
      }
      const id = assignId(this.workspaceId, found.key, content.id, {}, (x) => this.entries.has(x));
      const title = titleOf(baseName(found.key));
      await this.exec("doc.create", {
        workspaceId: this.workspaceId,
        id,
        parentId: null,
        title,
        properties: content.properties,
        markdown: content.body,
      });
      await this.exec("doc.delete", { id });
      const { hash, mtime, size, text: lca } = state;
      const entry: Entry = { ...newEntry(id, found.key), file: true, hash, mtime, size, lca };
      entry.trashed = true;
      this.setEntry(entry);
      const { deletedAt } = root;
      this.meta.files.trash[id] = { key: found.key, title, deletedAt: deletedAt!, parentId: null };
      this.persistLater(entry);
    }
  }

  // Files that went into the trash after another program edited or deleted them, unseen: no rescan
  // looks there, so a sync peer would never hear of the edit, and a deleted one is trashed like
  // the rest.
  private async absorbTrashed(moved: readonly Entry[]): Promise<void> {
    for (const entry of moved) {
      if (!entry.file) continue;
      const stat = await this.files.stat(filePath(entry.key));
      if (!stat && (await this.fetchMoved(entry))) continue;
      if (!stat && entry.lca !== null) {
        const { mtime, size, id } = await this.files.write(filePath(entry.key), entry.lca);
        Object.assign(entry, { mtime, size, fileId: id });
      }
      if (!stat || isAsSeen(stat, entry)) continue;
      const state = await readFileState(this.files, filePath(entry.key));
      if (state?.text == null || state.hash === entry.hash) continue;
      const was = { ...entry };
      const { text, hash, mtime, size } = state;
      Object.assign(entry, { lca: text, hash, mtime, size, fileId: state.id });
      if (!(await this.trashedToDatabase(entry))) revertEntry(entry, was);
    }
  }

  // `known`: whether its database is live; undefined when it never was one.
  private async defineRemote(exec: Exec, d: PeerDocument, known: boolean | undefined) {
    if (!d.database) {
      if (known) await exec("database.delete", { id: d.id });
      return;
    }
    if (known === false) await exec("database.restore", { id: d.id });
    if (known === undefined) {
      const title = d.database.properties.find((p) => p.type === "title");
      const view = d.database.views[0];
      await exec("database.create", {
        workspaceId: this.workspaceId,
        documentId: d.id,
        ...(title ? { titlePropertyId: title.id } : {}),
        ...(view ? { viewId: view.id, viewType: view.type } : {}),
      });
    }
    await exec("database.setDefinition", { id: d.id, definition: d.database });
  }

  // Puts a live document's files where `d` says. Null when another program moved them first.
  // Documents moved out of the way are added to `aside` unless their own turn comes.
  private async placeRemote(
    d: PeerDocument,
    folders: Set<string>,
    aside: Set<string>,
  ): Promise<Entry | null> {
    const parent = d.parentId === null ? null : this.entries.get(d.parentId);
    if (parent === undefined || parent?.trashed) {
      throw new Error(`Parent ${d.parentId} of ${d.id} has no files`);
    }
    const folder = parent?.key ?? "";
    if (parent && !parent.dir) {
      parent.dir = true;
      this.persistLater(parent);
    }
    folders.add(folder);
    const known = this.entries.get(d.id);
    const wanted = fileNameFor(d.title);
    if (known && !known.trashed && known.key === joinKey(folder, wanted)) return known;
    const holder = this.named(wanted).find((e) => e.id !== d.id && parentKey(e.key) === folder);
    if (holder) {
      const free = await this.freeName(folder, `${wanted} 1`, "");
      if (!(await this.relocate(holder, joinKey(folder, free), folders, { derive: false })))
        return null;
      aside.add(holder.id);
    }
    aside.delete(d.id);
    if (known?.trashed) {
      const doc = (await this.store.getDoc(d.id, { includeBody: false }))!.document;
      await this.restoreFromTrash(known, doc, folder, folders, false);
      if (this.schemas.has(d.id)) this.baseDirty.set(d.id, undefined);
      return known;
    }
    const key = joinKey(folder, await this.freeName(folder, wanted, d.id));
    if (known) {
      if (key !== known.key && !(await this.relocate(known, key, folders, { derive: false })))
        return null;
      return known;
    }
    const entry = newEntry(d.id, key);
    if (d.text === null) {
      await this.files.mkdir(key);
      entry.dir = true;
    }
    this.setEntry(entry);
    return entry;
  }

  // Makes a document's file hold `text`, unless another program changed it since the bridge last
  // read it: then it is left, to be read as that program's edit.
  private async writeRemote(entry: Entry, text: string | null): Promise<boolean> {
    if (text === textOf(entry)) return true;
    const path = filePath(entry.key);
    const state = await readFileState(this.files, path);
    if ((state?.hash ?? "") !== entry.hash) return false;
    if (text === null) {
      if (!entry.dir) {
        await this.files.mkdir(entry.key);
        entry.dir = true;
      }
      await this.files.remove(path);
      Object.assign(entry, { file: false, hash: "", mtime: 0, size: 0, lca: null, fmId: false });
      return true;
    }
    const hash = await hashOf(text);
    const written = await writeIfUnchanged(this.files, path, text, state);
    if (!written) return false;
    entry.file = true;
    entry.hash = hash;
    entry.mtime = written.mtime;
    entry.size = written.size;
    entry.fileId = written.id;
    entry.lca = text;
    entry.seen = undefined;
    entry.ahead = undefined;
    entry.fmId = readContent(text).id === entry.id;
    await this.notifySession(entry.id, text);
    return true;
  }

  // A document that was trashed elsewhere before this device had it.
  private async createInTrash(d: PeerDocument, doc: Document): Promise<void> {
    const entry = newEntry(d.id, await this.freeTrashKey(TRASH_DIR, fileNameFor(d.title)));
    entry.trashed = true;
    this.setEntry(entry);
    this.meta.files.trash[d.id] = {
      key: entry.key,
      title: doc.title,
      deletedAt: doc.deletedAt!,
      parentId: doc.parentId,
      sortKey: doc.sortKey,
    };
    if (d.text === null) {
      await this.files.mkdir(entry.key);
      entry.dir = true;
    } else {
      await this.writeRemote(entry, d.text);
    }
    this.persistLater(entry);
  }

  // The database went ahead of a document's files, which could not follow (another program was
  // there first): it goes back to what the folder says.
  private async followFolder(id: string): Promise<void> {
    if (this.isPending(id)) return;
    const row = await this.store.getDoc(id, { includeBody: true });
    if (!row) return;
    const doc = row.document;
    const entry = this.entries.get(id);
    try {
      if (!entry) {
        if (!doc.deletedAt) await this.exec("doc.delete", { id });
        await this.exec("doc.purge", { id });
        return;
      }
      const deletedAt = entry.trashed
        ? (this.meta.files.trash[id]?.deletedAt ?? doc.deletedAt ?? new Date().toISOString())
        : null;
      if (doc.deletedAt !== deletedAt) {
        await this.store.ports.db.write((tx) => tx.docs.update(id, { deletedAt }));
      }
      if (entry.trashed) return;
      const parentId = this.entryAt(parentKey(entry.key))?.id ?? null;
      const title = titleOf(baseName(entry.key));
      if (doc.parentId !== parentId) {
        await this.exec("doc.move", { id, parentId, sortKey: doc.sortKey });
      }
      if (doc.title !== title) await this.exec("doc.rename", { id, title });
      const body = row.body?.markdown ?? null;
      if (!entry.file && body === null) return;
      const content = readContent(entry.lca ?? "");
      await this.applyContent(id, { ...doc, parentId }, body, content, undefined, undefined, true);
    } catch (error) {
      this.onError(error);
    }
  }

  // ---- Attachments

  private async syncAttachments(events: readonly LydieEvent[]): Promise<void> {
    const records = this.meta.files.attachments;
    for (const e of events) {
      if (!e.type.startsWith("attachment.")) continue;
      const id =
        e.type === "attachment.created"
          ? (e.data as { attachment: Attachment }).attachment.id
          : (e.data as { id: string }).id;
      const row = await this.store.ports.db.read(
        async (tx) => (await tx.attachments?.get(id)) ?? null,
      );
      if (!row) {
        const gone = records[id];
        delete records[id];
        // The blob collector deletes the file later and needs to know where the bytes were.
        if (gone && !Object.values(records).some((r) => r.sha256 === gone.sha256)) {
          this.purgedBytes.set(gone.sha256, { path: gone.path, at: Date.now() });
        }
        continue;
      }
      const existing = records[id];
      let path = existing?.path;
      if (!path && e.type !== "attachment.created") {
        await this.foundKnown.promise;
        path = this.found.get(id)?.path;
      }
      if (!path) path = await this.placeAttachment(row);
      records[id] = recordOf(row, path);
      this.found.delete(id);
    }
  }

  // Bytes of a new attachment go from the staging area to the attachments folder under its file
  // name; bytes already in the vault (same SHA-256) are reused, not copied.
  // Only into a folder that resolves inside the vault (the folder setting travels with the vault,
  // and the folder may be a symlink); otherwise the bytes stay staged.
  private async placeAttachment(row: Attachment): Promise<string> {
    const staged = this.stagingPath(row.sha256);
    const known = this.attachmentPath(row.sha256);
    const released = this.purgedBytes.get(row.sha256)?.path;
    for (const path of [known, released]) {
      if (!path || !(await this.blobFile(path))) continue;
      // A copy staged meanwhile is not needed: the bytes are in the vault.
      this.purgedBytes.delete(row.sha256);
      await this.files.remove(staged);
      return path;
    }
    const configured = this.attachmentsFolder || "attachments";
    let folder = configured;
    if (!(await this.resolveVault(`${folder}/x`))) folder = "attachments";
    const dot = row.filename.lastIndexOf(".");
    const stem = fileNameFor(dot > 0 ? row.filename.slice(0, dot) : row.filename);
    const ext = dot > 0 ? row.filename.slice(dot).replace(/[^.\w-]/g, "") : "";
    let name = `${stem}${ext}`;
    for (let i = 1; await exists(this.files, joinKey(folder, name)); i++) {
      name = `${stem} ${i}${ext}`;
    }
    const path = `${folder}/${name}`;
    const target = await this.resolveVault(path, { followLast: false });
    if (!target) {
      console.warn(`[bridge-fs] attachments folder ${configured} is outside the vault`);
    } else if (await exists(this.files, staged)) {
      await this.files.move(staged, target);
    } else {
      // The same bytes are a file of the person's own: that one stays theirs, so deleting this
      // attachment later does not delete it.
      const own = this.foundPath(row.sha256);
      const data = own && (await this.files.read(own));
      if (data) await this.files.write(target, data.bytes);
    }
    return path;
  }

  private findFilesLater(): void {
    if (this.indexed) void this.findFiles();
  }

  // Brings the attachment rows of the vault's own files in step with the folder. Hashing them can
  // take long, so only writing the rows waits its turn on the queue.
  private findFiles(): Promise<void> {
    this.findAgain = true;
    this.finding ??= (async () => {
      try {
        while (this.findAgain && !this.closed) {
          this.findAgain = false;
          await this.findFilesOnce();
        }
      } catch (error) {
        this.onError(error);
      } finally {
        this.finding = null;
        this.foundKnown.resolve();
      }
    })();
    return this.finding;
  }

  private async findFilesOnce(): Promise<void> {
    const [listed, rows] = await Promise.all([
      listVaultFiles(this.files, this.skipped),
      this.store.ports.db.read(
        async (tx) =>
          (await tx.attachments?.list(this.workspaceId, { includeDeleted: true })) ?? [],
      ),
    ]);
    const known = new Map(rows.map((row) => [row.id, row]));
    const recorded = this.recordedPaths();
    const own = listed.filter((f) => !recorded.has(f.path));
    const names = vaultFileNames(
      own.map((f) => f.path),
      Object.values(this.meta.files.attachments).map((r) => r.filename),
    );
    const ids = new Set<string>();
    const changed: { file: VaultFile; row: Attachment; sha256: string | null }[] = [];
    for (const file of own) {
      const id = vaultFileId(this.workspaceId, file.path);
      ids.add(id);
      const before = known.get(id);
      const at = new Date(file.mtime).toISOString();
      const same = before?.size === file.size && before.updatedAt === at;
      if (same) this.found.set(id, { path: file.path, sha256: before.sha256 });
      const filename = names.get(file.path)!;
      if (same && before.filename === filename) continue;
      const row: Attachment = {
        id,
        workspaceId: this.workspaceId,
        documentId: null,
        filename,
        contentType: vaultFileType(file.path),
        size: file.size,
        sha256: "",
        createdAt: before?.createdAt ?? at,
        updatedAt: at,
        deletedAt: null,
        createdBy: BRIDGE_REF,
        updatedBy: BRIDGE_REF,
      };
      changed.push({ file, row, sha256: same ? before.sha256 : null });
    }
    this.foundKnown.resolve();
    const gone = rows
      .filter((row) => row.createdBy === BRIDGE_REF && !ids.has(row.id))
      .map((row) => row.id);
    if (gone.length) await this.putFound([], gone);
    for (let i = 0; i < changed.length && !this.closed; i += FILES_AT_ONCE) {
      const read = await mapLimit(
        changed.slice(i, i + FILES_AT_ONCE),
        4,
        async ({ file, row, sha256 }) => {
          if (this.closed) return null;
          try {
            if (sha256) return { path: file.path, row: { ...row, sha256 } };
            const data = await this.files.read(file.path);
            if (!data) return null;
            const updatedAt = new Date(data.mtime).toISOString();
            const hash = await hashOf(data.bytes);
            return { path: file.path, row: { ...row, size: data.size, updatedAt, sha256: hash } };
          } catch (error) {
            this.onError(error);
            return null;
          }
        },
      );
      await this.putFound(read.filter((r) => r !== null));
    }
  }

  private async putFound(
    files: readonly { path: string; row: Attachment }[],
    gone: readonly string[] = [],
  ): Promise<void> {
    await this.queue.run(async () => {
      // Recorded while they were read: Lydie put the file there.
      const records = this.meta.files.attachments;
      const recorded = this.recordedPaths();
      const put = files.filter((f) => !recorded.has(f.path));
      const drop = gone.filter((id) => !Object.hasOwn(records, id));
      await this.store.ports.db.write(async (tx) => {
        if (!tx.attachments) return;
        for (const id of drop) await tx.attachments.purge(id);
        for (const { row } of put) {
          if (await tx.attachments.get(row.id)) await tx.attachments.purge(row.id);
          await tx.attachments.insert(row);
        }
      });
      for (const id of drop) this.found.delete(id);
      for (const { path, row } of put) this.found.set(row.id, { path, sha256: row.sha256 });
    });
  }

  // Files that have a record, or had one and wait for the blob collector to delete them.
  private recordedPaths(): Set<string> {
    return new Set([
      ...Object.values(this.meta.files.attachments).map((r) => r.path),
      ...[...this.purgedBytes.values()].map((p) => p.path),
    ]);
  }

  private foundPath(sha256: string): string | null {
    for (const f of this.found.values()) if (f.sha256 === sha256) return f.path;
    return null;
  }

  // Blob keys are SHA-256 hex (the contract's attachment schema); anything else names no file.
  private stagingPath(sha256: string): string {
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`Not a blob key: ${sha256}`);
    return `${META_DIR}/staging/${sha256}`;
  }

  // A vault-relative path from data (attachments.json, settings), or null when it is not a plain
  // relative path or resolves outside the vault, symlinks included (VaultFiles.contains).
  private async resolveVault(
    path: string,
    options?: { followLast?: boolean },
  ): Promise<string | null> {
    if (!isPlainRelativePath(path, this.files.platform)) return null;
    return (await this.files.contains(path, options)) ? path : null;
  }

  // The attachment file at `path` if it is inside the vault (a symlink is followed only when its
  // target is inside too).
  private async blobFile(path: string): Promise<string | null> {
    const inside = await this.resolveVault(path);
    return inside && (await exists(this.files, inside)) ? inside : null;
  }

  private attachmentPath(sha256: string): string | null {
    for (const r of Object.values(this.meta.files.attachments))
      if (r.sha256 === sha256) return r.path;
    return null;
  }

  // Where the bytes are in the vault: an attachment's file, or a released one not deleted yet.
  private async vaultBytes(sha256: string): Promise<string | null> {
    for (const path of [this.attachmentPath(sha256), this.purgedBytes.get(sha256)?.path]) {
      const found = path ? await this.blobFile(path) : null;
      if (found) return found;
    }
    await this.foundKnown.promise;
    return this.foundPath(sha256);
  }

  // The runtime's Blob port on the vault: bytes are files of the folder (or staged under
  // `.lydie/staging/` until `attachment.create` names them).
  readonly blob = {
    folder: {
      attachmentsFolder: () => this.attachmentsFolder,
      settings: () => this.options.settings?.() ?? {},
      pathOf: (id: string) =>
        this.meta.files.attachments[id]?.path ?? this.found.get(id)?.path ?? null,
      keyOf: (id: string) => this.entries.get(id)?.key ?? null,
      hasNote: (id: string) => this.entries.get(id)?.file ?? false,
      headOf: async (id: string, properties?: Properties): Promise<string | null> => {
        const entry = this.entries.get(id);
        if (!entry?.file) return null;
        const text = (await readFileState(this.files, filePath(entry.key)))?.text;
        if (text == null) return null;
        const content = readContent(text);
        if (properties && content.frontmatterError === null) {
          const values = mergeFrontmatter(content.frontmatter, properties);
          if (Object.keys(values).length > 0) {
            content.prefix = headFor(content.prefix, values, dominantEol(text));
            content.frontmatter = values;
          }
        }
        return headWithId(content, id);
      },
    },
    put: async (key: string, data: Uint8Array): Promise<void> => {
      await this.queue.run(async () => {
        if (await this.blob.has(key)) return;
        if (!(await this.isHere())) throw FOLDER_GONE;
        await this.files.write(this.stagingPath(key), data);
      });
    },
    get: async (key: string): Promise<Uint8Array | null> => {
      for (const candidate of [await this.vaultBytes(key), this.stagingPath(key)]) {
        if (!candidate) continue;
        const data = await this.files.read(candidate);
        if (data) return data.bytes;
      }
      return null;
    },
    delete: async (key: string): Promise<void> => {
      await this.queue.run(async () => {
        const used = Object.values(this.meta.files.attachments).some((r) => r.sha256 === key);
        const path = this.purgedBytes.get(key)?.path;
        // The entry itself: a symlink is removed, never what it points to.
        const target = path && !used ? await this.resolveVault(path, { followLast: false }) : null;
        if (target) await this.files.remove(target);
        await this.files.remove(this.stagingPath(key));
        // Only once the file is gone, so a failed delete is tried again.
        this.purgedBytes.delete(key);
      });
    },
    has: async (key: string): Promise<boolean> =>
      (await this.vaultBytes(key)) !== null || exists(this.files, this.stagingPath(key)),
    // Staged bytes (by mtime) and released vault files (by release time): what the collector may
    // delete. Attachment files in use are not listed; they are the user's files.
    list: async (): Promise<BlobEntry[]> => {
      const out = new Map<string, BlobEntry>();
      const staging = `${META_DIR}/staging`;
      for (const entry of (await this.files.list(staging).catch(() => null)) ?? []) {
        if (!/^[0-9a-f]{64}$/.test(entry.name)) continue;
        const info = await this.files.stat(joinKey(staging, entry.name)).catch(() => null);
        if (info?.kind === "file") out.set(entry.name, { key: entry.name, modifiedAt: info.mtime });
      }
      for (const [key, { at }] of this.purgedBytes) {
        const staged = out.get(key);
        out.set(key, { key, modifiedAt: Math.max(at, staged?.modifiedAt ?? 0) });
      }
      return [...out.values()];
    },
  };

  // ---- Open documents (S2)

  // Registers the holder of an open document. External changes to its file are merged with the
  // holder's state and delivered as steps; conflicts keep both versions (see writeDocument).
  async openDocument(id: string, handle: DocumentHandle): Promise<OpenDocument> {
    return this.queue.run(async () => {
      const entry = this.entries.get(id);
      if (!entry || entry.trashed) throw new Error(`Document ${id} has no file in this vault`);
      let source = "";
      if (entry.file) {
        const state = await readFileState(this.files, filePath(entry.key));
        source = state?.text ?? entry.lca ?? "";
      }
      const session: Session = { id, handle, base: source, parsed: null, ended: false };
      let open = this.sessions.get(id);
      if (!open) this.sessions.set(id, (open = new Set()));
      open.add(session);
      return {
        get source() {
          return session.base;
        },
        save: (doc) => this.saveDocument(session, doc),
        close: () => this.endSession(session),
      };
    });
  }

  private endSession(session: Session): void {
    session.ended = true;
    const open = this.sessions.get(session.id);
    open?.delete(session);
    if (open?.size === 0) this.sessions.delete(session.id);
  }

  // The document's file was deleted or the document purged: every editor on it is told so.
  private endSessions(id: string): void {
    const open = this.sessions.get(id);
    this.sessions.delete(id);
    for (const session of open ?? []) {
      session.ended = true;
      session.handle.onClosed?.("deleted");
    }
  }

  private async saveDocument(
    session: Session,
    doc: DocInput,
  ): Promise<{ changed: boolean; verified: boolean }> {
    if (session.ended) return { changed: false, verified: true };
    const result = save({ original: session.parsed ?? session.base, doc });
    // The verification's parse of what was saved: the next save starts from it.
    session.parsed = result.parse;
    if (result.source === session.base) return { changed: false, verified: result.verified };
    session.base = result.source;
    const body = readContent(result.source).body;
    await this.runtime.execute(
      "doc.updateBody",
      { id: session.id, markdown: body },
      { actor: this.options.actor, history: false },
    );
    return { changed: true, verified: result.verified };
  }

  // The file of an open document now holds `final`: bring the editor there, keeping its unsaved
  // edits when they merge, or saving them next to the file when they conflict.
  private async notifySession(id: string, final: string): Promise<void> {
    for (const session of [...(this.sessions.get(id) ?? [])]) {
      if (!session.ended) await this.notifyOne(session, final);
    }
  }

  private async notifyOne(session: Session, final: string): Promise<void> {
    const id = session.id;
    if (session.base === final) return;
    let doc: DocInput;
    try {
      doc = await session.handle.getDoc();
    } catch (error) {
      this.onError(error);
      return;
    }
    const result = reconcile({ base: session.parsed ?? session.base, disk: final, doc });
    if (result.status === "clean") {
      // The editor now holds the merge: the disk text plus its own unsaved edits, which its next
      // save writes. The base stays what is on disk.
      session.base = final;
      session.parsed = result.source === final ? result.parse : null;
      await session.handle.applySteps(result.steps, { source: result.source });
      return;
    }
    const entry = this.entries.get(id);
    if (entry) await this.saveConflict(entry, result.ours, result.conflicts);
    const reload = reconcile({ base: result.ours, disk: final, doc });
    session.base = final;
    session.parsed = null;
    if (reload.status === "clean") {
      await session.handle.applySteps(reload.steps, { source: final });
    }
  }
}

// ---- Helpers

// Two changes to the properties of `base`, by key. null when both changed one, differently.
function mergeProperties(
  base: Properties,
  ours: Properties,
  theirs: Properties,
): Properties | null {
  const at = (from: Properties, key: string) => JSON.stringify(ownValue(from, key));
  const out: Properties = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const [was, mine, other] = [at(base, key), at(ours, key), at(theirs, key)];
    if (mine !== other && mine !== was && other !== was) return null;
    const from = mine === was ? theirs : ours;
    if (Object.hasOwn(from, key)) out[key] = from[key]!;
  }
  return out;
}

// The file was written and the database could not follow: what they last agreed on is as before.
function revertEntry(entry: Entry, { file, hash, lca, fmId }: Entry): void {
  // Read again on the next open if the write that is to merge them never happens.
  const ahead = entry.lca ?? undefined;
  Object.assign(entry, { file, hash, lca, fmId, ahead, mtime: 0, seen: entry.hash || undefined });
}

const textOf = (entry: Entry) => (entry.file ? (entry.lca ?? "") : null);

function newEntry(id: string, key: string): Entry {
  return {
    id,
    key,
    file: false,
    dir: false,
    hash: "",
    fmId: false,
    mtime: 0,
    size: 0,
    lca: null,
    trashed: false,
  };
}

function linkRow(
  doc: Document,
  link: ExtractedLink,
  targetId: string | null,
  property: string | null,
): LinkRow {
  return {
    id: uuid(),
    workspaceId: doc.workspaceId,
    sourceId: doc.id,
    sourceBlockId: link.sourceBlockId,
    targetId,
    targetRef: link.target,
    targetKey: targetKey(link.target),
    targetHeading: link.heading,
    targetBlockId: link.blockId,
    kind: link.kind,
    syntax: link.syntax,
    sourceProperty: property,
  };
}

async function propertyLinkRows(tx: DbRead, doc: Document): Promise<LinkRow[]> {
  const rows: LinkRow[] = [];
  for (const link of propertyLinks(doc.properties, await relationKeysOf(tx, doc))) {
    // A relation id keeps its target in the trash, as a live link would.
    const targetId =
      (await resolveLink(tx, doc, link)) ?? ((await tx.docs.get(link.target)) ? link.target : null);
    rows.push(linkRow(doc, link, targetId, link.property));
  }
  return rows;
}

function definitionInput(def: DatabaseDefinition): DefinitionInput {
  const { config, properties, views } = baseDefinitionOf(def);
  return { config, properties: [...properties], views: [...views] };
}

// Enough of a definition to read its rows' values with, before the database holds it.
function schemaOf(databaseId: string, definition: DefinitionInput): DatabaseProperty[] {
  return definition.properties.map((p) => ({ ...p, databaseId }) as DatabaseProperty);
}

function signal(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

function exclusions(attachmentsFolder: string, exclude: readonly string[]) {
  const attachments = attachmentsFolder.replace(/^\/+|\/+$/g, "");
  const patterns = globMatcher(exclude);
  return (key: string) => patterns(key) || (attachments !== "" && isUnder(key, attachments));
}

// What a .base file can say about a database, to tell whether an operation changed it.
function definitionKey(def: DatabaseDefinition): string {
  return JSON.stringify(baseDefinitionOf(def));
}

// Documents an operation's events touched, in order.
function idsOf(events: readonly LydieEvent[]): string[] {
  const ids: string[] = [];
  for (const e of events) {
    switch (e.type) {
      case "doc.created":
        ids.push(e.data.document.id);
        break;
      case "doc.deleted":
        ids.push(...e.data.deletedIds);
        break;
      case "doc.restored":
        ids.push(...e.data.restoredIds);
        break;
      case "doc.purged":
        ids.push(...e.data.purgedIds);
        break;
      case "doc.renamed":
      case "doc.moved":
      case "doc.propertiesChanged":
      case "doc.bodyUpdated":
        ids.push(e.data.id);
        break;
      default:
        break;
    }
  }
  return [...new Set(ids)];
}

// The lower-case file name a `[[link]]` value names: its last path segment, without `.md`.
function linkedName(value: string): string {
  const inner = value.replace(/^\[\[/, "").replace(/\]\]$/, "");
  const target = inner.split("|")[0]!.split("#")[0]!.trim().replace(/\.md$/i, "");
  return (target.split("/").pop() ?? "").toLowerCase();
}

function hasIds(value: Properties[string]): boolean {
  return Array.isArray(value) && value.some((x) => isUuid(x));
}

// Links that resolved to nothing, as `fromFileValue` leaves them.
function hasLinks(value: Properties[string]): boolean {
  return Array.isArray(value) && value.some((x) => x.trimStart().startsWith("[["));
}

// A frontmatter value as YAML gave it, compared with one the bridge would write.
const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];

function isFileValue(value: unknown): value is string | string[] {
  return (
    typeof value === "string" || (Array.isArray(value) && value.every((x) => typeof x === "string"))
  );
}

function sameFileValue(written: unknown, rendered: Properties[string]): boolean {
  const text = (x: unknown) => (typeof x === "string" ? x : JSON.stringify(x));
  const items = (v: unknown) =>
    Array.isArray(v) ? v.map(text) : v === null || v === undefined ? [] : [text(v)];
  return JSON.stringify(items(written)) === JSON.stringify(items(rendered));
}

// Documents whose only change is to their properties: their files keep the body they have.
function propertiesOnly(events: readonly LydieEvent[]): Set<string> {
  const only = new Set<string>();
  const other = new Set<string>();
  for (const e of events) {
    if (e.type === "doc.propertiesChanged") only.add(e.data.id);
    else for (const id of idsOf([e])) other.add(id);
  }
  for (const id of other) only.delete(id);
  return only;
}

// The frontmatter block (with BOM) that makes `prefix` hold `frontmatter`. @lydie/markdown's save
// rewrites only the keys that changed, keeping comments, quoting and order; the body is not part of
// the source it edits, so it is never re-serialised.
function headFor(prefix: string, frontmatter: Record<string, unknown>, eol: string): string {
  const head = save({ original: prefix, doc: parse(prefix).doc, properties: frontmatter }).source;
  const hadFrontmatter = prefix.replace(/^\uFEFF/, "") !== "";
  return !hadFrontmatter && eol === "\r\n" ? head.replace(/\r?\n/g, "\r\n") : head;
}

// A file's frontmatter block, naming the document's id where the file leaves it to its path.
function headWithId({ prefix, frontmatter, frontmatterError, id, body }: FileContent, own: string) {
  if (frontmatterError !== null || id === own) return prefix;
  if (id !== null) return prefix.replace(/^id:.*$/m, `id: ${own}`);
  if (frontmatter && Object.hasOwn(frontmatter, "id")) return prefix;
  const opening = /^\uFEFF?---[^\n]*\n/.exec(prefix)?.[0];
  if (!opening) return prefix + frontmatterBlock({ id: own }, dominantEol(body));
  const eol = opening.endsWith("\r\n") ? "\r\n" : "\n";
  return `${opening}id: ${own}${eol}${prefix.slice(opening.length)}`;
}

function newLinkTarget(
  oldRef: string,
  syntax: "wikilink" | "markdown",
  sourceKey: string,
  targetKey: string,
  oldTargetKey: string | undefined,
): string | undefined {
  const ref = oldRef.trim();
  // `![[Tasks.base]]` embeds a database: its file is `<Folder>/<Folder>.base`, named after it.
  if (/\.base$/i.test(ref)) {
    if (oldTargetKey !== undefined && baseName(oldTargetKey) === baseName(targetKey))
      return undefined;
    const file = `${baseName(targetKey)}${BASE_EXT}`;
    return ref.includes("/") ? `${targetKey}/${file}` : file;
  }
  const md = /\.md$/i.test(oldRef) ? MD : "";
  if (syntax === "markdown" && /^\.\.?\//.test(ref)) {
    let rel = relativeKey(parentKey(sourceKey), targetKey);
    if (!rel.startsWith(".") && ref.startsWith("./")) rel = `./${rel}`;
    return rel + md;
  }
  if (!ref.replace(/\.md$/i, "").includes("/")) {
    if (oldTargetKey !== undefined && baseName(oldTargetKey) === baseName(targetKey))
      return undefined;
    return baseName(targetKey) + md;
  }
  return targetKey + md;
}

function memoryDocs(docs: Map<string, Document>): DbRead {
  const byKey = new Map<string, Document[]>();
  for (const d of docs.values()) {
    if (d.deletedAt) continue;
    const key = linkKey(d.title);
    const list = byKey.get(key) ?? [];
    list.push(d);
    byKey.set(key, list);
  }
  for (const list of byKey.values()) {
    list.sort((a, b) =>
      a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1,
    );
  }
  const unsupported = () => {
    throw new Error("not available during indexing");
  };
  return {
    docs: {
      get: async (id) => docs.get(id) ?? null,
      getMany: async (ids) => ids.flatMap((id) => docs.get(id) ?? []),
      children: unsupported,
      childEntries: unsupported,
      trashed: unsupported,
      descendants: unsupported,
      tree: unsupported,
      ancestors: async (id) => {
        const out: Document[] = [];
        for (let p = docs.get(id)?.parentId; p; p = docs.get(p)?.parentId) {
          const parent = docs.get(p);
          if (!parent) break;
          out.push(parent);
        }
        return out;
      },
      findAllByLinkKeys: async (_ws, keys) =>
        new Map(keys.flatMap((key) => (byKey.has(key) ? [[key, byKey.get(key)!]] : []))),
    },
    bodies: { get: unsupported },
    links: { backlinks: unsupported, unresolved: unsupported },
  };
}

function attachmentOf(id: string, r: AttachmentRecord): Attachment {
  return {
    id,
    workspaceId: r.workspaceId,
    documentId: r.documentId,
    filename: r.filename,
    contentType: r.contentType,
    size: r.size,
    sha256: r.sha256,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    deletedAt: r.deletedAt,
    createdBy: r.createdBy,
    updatedBy: r.updatedBy,
  };
}

function recordOf(a: Attachment, path: string): AttachmentRecord {
  return {
    path,
    workspaceId: a.workspaceId,
    documentId: a.documentId,
    filename: a.filename,
    contentType: a.contentType,
    size: a.size,
    sha256: a.sha256,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    deletedAt: a.deletedAt,
    createdBy: a.createdBy ?? null,
    updatedBy: a.updatedBy ?? null,
  };
}
