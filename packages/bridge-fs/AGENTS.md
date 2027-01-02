# AGENTS.md - @lydie/bridge-fs

The file bridge: keeps the local database an index of a folder of Markdown files and the folder in
step with operations. The folder is the source of truth (plan §1): everything the bridge writes to
the database can be rebuilt from the folder and its `.lydie/`. Runs in Node (Electron main, CLI,
MCP) and in the browser (the web app's own workspace, a folder in OPFS); the bridge reaches the
folder only through the files port (see "Files port").

Licence: AGPL-3.0-only.

## May depend on

`@lydie/store`, `@lydie/markdown`, `@lydie/contract`, `@lydie/runtime` (createRuntime, resolveLink,
linkKey, targetKey, uuid). External: `yaml` (reads `lydie.id` of .base files), `@parcel/watcher`
(the Node files only), `fractional-indexing` (sort keys), `prosemirror-model` and
`prosemirror-transform` (open documents' steps). `client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Public API (`src/index.ts`)

```ts
openVault({ folder, files?, databasePath?, dataDir?, actor?, watch?: boolean | WatchOptions, hooks?,
            onError?, gettingStarted?, indexInBackground?, indexAfter?, extractWorker? })
  : Promise<Vault>
// Node: the database, snapshots, device state, git and extraction threads around openVaultWith.
// files: the folder's VaultFiles (see "Files port"). Default: nodeVaultFiles(realpath(folder),
// { hooks }). With other files, `folder` only names the workspace (status, the default database
// path: a hash of the string), `hooks` does nothing and git version history falls back to snapshots.
Vault = { folder, workspaceId, databasePath, store, runtime, bridge, blob, index: IndexReport,
          indexed: Promise<IndexReport>, gettingStartedId, status(): VaultStatus,
          subscribe(events => …), close() }
// indexInBackground (the desktop app, and the web app for a folder it opened before): resolve
// once the database is open and `.lydie/` read; the folder is indexed after (`indexed`; `index` is
// all zero until then, status "indexing"). The bridge's queue starts with the index, so
// operations' file writes, open documents, rescans and settings wait for it; `pathOf` and turning
// MCP on (vault service) wait too. Callers hold back their own writes until `indexed` (the
// desktop's VaultManager does for windows, the web app's `after-index.ts` for its backend):
// indexing compares the database with the folder, and a change committed meanwhile could be undone.
// `indexAfter` (a promise) holds the index back until it settles, with the queue held from the
// start: the web app passes "the first screen has its data", since index and app share one
// database connection. A
// folder opened for the first time while empty is indexed before resolving either way.
// gettingStarted (desktop only; not the CLI or MCP): when this open writes `.lydie/workspace.json`
// into a folder that held nothing but system files (.DS_Store, Thumbs.db, …), write the Getting
// started page (LYD-313) in one transaction off the undo stack; `gettingStartedId` is its id, else
// null. A folder with notes, an `.obsidian/` or an earlier `.lydie/` never gets it.
// Every open writes the workspace's row (`Store.workspaces.put`) with the folder's name, which is
// its name: the runtime refuses `workspace.rename` here ("Rename the folder instead").
// extractWorker: starts a thread for the index's Markdown extraction (see "Indexing cost").
// Default: `src/extract-worker.ts`, which runs under Bun; a bundle passes its build of
// `@lydie/bridge-fs/extract-worker` (the desktop app: `?modulePath`); null: this thread only.
defaultDataDir(), databasePathFor(folder, dataDir), LOCAL_USER, runnableOperations()
canonicalFolder(folder)               // the folder's identity (database, MCP token, chats), see "Paths"
nodeVaultFiles(root, { hooks? }) : VaultFiles   // a directory on this disk; WriteHooks (beforeRename)
VaultFiles, VaultChange, VaultStat, VaultDirEntry, VaultFileData, FileRead   // types
// `@lydie/bridge-fs/memory`: memoryVaultFiles(initial?) : MemoryVaultFiles (VaultFiles +
// snapshot({ lydie? }), watching), for tests.

bridge.status / onStatus(fn)          // VaultStatus { state, folder, workspaceId, indexed, total,
                                      //   documents, watching, lastIndex, error }
bridge.onExternalChange(fn)           // { ids } changed by another program
bridge.onConflict(fn)                 // FileConflict { id, path, conflictPath, conflictId, conflicts, at }
bridge.openDocument(id, handle)       // S2, see below → { source, save(doc), close() }
bridge.rescan(paths = [""]), bridge.idle(), bridge.pathOf(id), bridge.idOf(path)
bridge.attachPeer(onSettled, { mayEdit? })   // see "Sync peer" → { run(task), detach() }
BRIDGE_ACTOR                          // { type: "system", id: "file-bridge" }
extractBody                           // @lydie/markdown's extract in the runtime's Extract shape
readContent(source), prefixLength(source), deriveId(workspaceId, key)
```

`@lydie/bridge-fs/browser` (`src/browser.ts`, no Node imports):

```ts
openVaultWith({ folder, files, databasePath, openStore, versionFiles, device?, git?, noGit?,
                extractPool?, workspaceId?, actor?, watch?, onError?, gettingStarted?: mode | false,
                exports?, indexInBackground? }) : Promise<Vault>
// What openVault runs (`open-vault.ts`), with the host's parts: `folder` and `databasePath` are
// names, `openStore` opens the database, `versionFiles` is where snapshots live (outside the
// folder), `workspaceId` is what a folder opened for the first time gets. No `git`: the setting
// cannot be turned on (`noGit` says why). `gettingStarted` is the Getting started page's mode.
handleVaultFiles(directoryHandle) : VaultFiles   // OPFS or a picked folder (see "Files port")
memoryVaultFiles(initial?), LOCAL_USER, runnableOperations(), BRIDGE_ACTOR
writeFolderFrom({ store, blob?, workspaceId }, files, versionFiles)   // see "From a database"
finishFolderFrom(source, vault, { layouts? }), FolderMismatchError
```

The bridge's own code needs no Node: SHA-256 of files is WebCrypto (`hashOf`), the ids'
(`deriveId`, synchronous) the runtime's `sha256Bytes`; extraction threads come in as
`extractPool` (`StartExtractPool`); snapshots are written through a `VaultFiles` of their
directory. `browser.test.ts` opens vaults that way on a fake of OPFS.

`openVault` creates the store (database outside the folder), the runtime (`extract: extractBody`,
`blob: bridge.blob`, `events`: the bridge) and indexes the folder. The runtime only gets the
contract operations it has handlers for (`runnableOperations`), so a contract change ahead of the
runtime does not stop vaults from opening.

## Files port (`files.ts`)

**All access to the vault folder goes through one `VaultFiles`** (the bridge's `files` option).
Nothing in the bridge, scan, meta, settings or databases code may import `node:fs` or build an
absolute path into the folder. A new place for a folder (one picked in a browser, a cloud drive)
is a `VaultFiles` implementation under the same bridge, never a new sync peer (plan §4).

```ts
VaultFiles = {
  stat(path): Promise<{ kind: "file" | "dir" | "other"; mtime; size; id? } | null>  // no symlink following
  list(dir): Promise<{ name; kind }[] | null>       // null: not a readable folder
  read(path): Promise<{ bytes; mtime; size; id? } | null>
  readText(path): Promise<string | null>            // lossy UTF-8
  write(path, data): Promise<{ mtime; size; id? }>  // atomic, creates parents
  replace(path, data): Promise<{ … } | null>        // `write`, but never makes a file: null
  move(from, to): Promise<boolean>                  // refuses to overwrite (case-only renames
                                                    // allowed); false: nothing at `from`
  replace?(path, data, seen): Promise<… | null>     // write, only while the file is as `seen`; null
                                                    // when it is not. Without it: stat, then write
  remove(path, { recursive? }?): Promise<void>      // nothing there is fine
  removeIfEmpty(dir): Promise<boolean>              // ignores .DS_Store; true when gone
  mkdir(path): Promise<void>                        // with parents
  contains(path, { followLast? }?): Promise<boolean> // stays inside once links are resolved
  watch(listener: (changes: VaultChange[]) => void): Promise<{ close() }>
}
VaultChange = { type: "create" | "update" | "delete"; path } | { type: "rescan" }
```

- Paths are vault-relative POSIX (`Notes/Idea.md`), "" is the folder; a document key is its
  folder's path and `filePath(key)` its note's.
- `watch` reports every change, the port's own writes included (the bridge recognises its own
  writes by hash). Debouncing, the rename window and ignoring `.git`, `node_modules`, `.obsidian`,
  `.DS_Store` and temp files are `watch.ts`'s (`watchFolder`), the same for every implementation.
- Paths from data that travels with the folder (`.lydie/attachments.json`, `.lydie/trash.json`,
  the attachments folder setting) must be `isPlainRelativePath` (meta.ts drops records that are
  not) and pass `contains` before an attachment is read, placed or deleted (`resolveVault` in
  bridge.ts). The Node files resolve symlinks (`resolveInside`); memory files have none.
- A file's `id` is its identity on its disk: the Node files give `dev:ino:birthtime` (read as
  bigints, so Windows' 64-bit file ids are exact; the creation time tells a later file given a
  freed inode apart). It survives renames and in-place edits, not another program's atomic save.
  Memory and handle files have none, and the bridge then pairs as before.
- `readFileState(files, path)` adds the text (null when not UTF-8) and SHA-256 to `read`.
- Implementations: `node-files.ts` (`nodeVaultFiles`: `node:fs`, temp file + fsync + rename,
  `WriteHooks` for crash tests, @parcel/watcher with native ignores), `memory-files.ts`
  (`memoryVaultFiles`: case-sensitive names, strictly increasing mtimes, no symlinks) and
  `handle-files.ts` (`handleVaultFiles`: File System API directory handles; atomic writes are
  `createWritable()`, which replaces the file on `close`; `move()` where the handle has it, else
  copy and delete; `watch` hears only its own writes, so one page at a time writes a folder;
  folders' mtime is 0). `files.test.ts` runs one contract against all of them, the handles on
  `fake-handles.ts` (an in-memory `FileSystemDirectoryHandle`, with and without `move`); the web
  app's e2e runs them on real OPFS. `memory.test.ts` runs the bridge's main paths on memory
  files, with a `folder` that does not exist on disk.
- The shape follows `@lydie/platform`'s `WorkspaceFiles` (relative paths, stat/list/read/write/
  rename/delete/watch), so an adapter from it is thin: `move` = stat + `rename`, `removeIfEmpty` =
  `list` + `delete`, `watch` maps `FileChange` one to one. bridge-fs does not depend on platform.
- Outside the folder's port, on purpose: the database, snapshots (`version-store.ts`, beside the
  database, through a `VaultFiles` of their own directory), git (`git-versions.ts`, needs the
  folder on this disk), `exportsTo` (a directory the CLI saves zips to) and `vault.ts`'s Node
  wiring (realpath, data directory, device state).

## On-disk rules

- **Documents.** Every `.md` file and every folder is a document; `Note.md` and `Note/` together are
  one document (a note with children). A folder without a note has no body (`body: null`) and gets
  `Note.md` when it is given a body or properties. Hidden names (`.obsidian`, `.git`, `.trash`,
  `.lydie`, dot-files), `node_modules`, the attachments folder and `exclude` globs from
  `.lydie/workspace.json` are not indexed. Symlinks are skipped. Files that are not UTF-8 are never
  indexed and never written.
- **Title = file name.** Renames rename the file (and folder). A title a file cannot hold (`/:*?"<>|#^[]`,
  control characters, leading dots, trailing dots and spaces, a Windows device name such as `CON` or
  `nul.txt`, which gets a "-") is turned into a file name valid on every OS, and the title then
  follows the name, so a rebuild gives the same title. Names are unique case-insensitively, Obsidian
  style ("Name 1"). A file whose name only macOS or Linux allows (`a:b.md`, `CON.md`) is indexed and
  kept under its name.
- **Body and properties.** The database body is the file minus its frontmatter (and BOM). Frontmatter
  values the contract can hold (string, number, boolean, null, string list) are `properties`; others
  stay in the file untouched. Property edits rewrite only changed keys (@lydie/markdown `save`). Body
  writes keep the frontmatter bytes, the file's line endings (new lines get CRLF in CRLF files) and
  its final newline. Nothing is written when the content is unchanged.
- **Ids** (`ids.ts`): `.lydie/ids.json[key]` > an `id:` in the frontmatter (a UUID; a ULID from before November 2026 reads as the same id) > `deriveId(workspace,
key)`. Only documents Lydie creates get `id:` (plan §3). Pristine notes are never rewritten: a
  rename of one is recorded in `.lydie/ids.json`, which holds only ids that differ from the default.
- **Order**: siblings sort by name (natural, case-insensitive) unless `.lydie/order.json` lists the
  folder; then the listed names come first in that order. The bridge writes a folder's list only when
  the database's order differs from the default, and removes it when it matches again.
- **Trash**: `doc.delete` moves the file and folder to `.trash/<same path>` (deduped) and records every
  document of the subtree in `.lydie/trash.json` (key, title, deletedAt; the root also parentId and
  sortKey). Restore moves it back; purge deletes it. Only what trash.json lists is indexed from
  `.trash/`; trashed files that vanish are purged.
- **Attachments**: `Blob.put` stages bytes in `.lydie/staging/<sha256>`; `attachment.create` moves them
  to the attachments folder (`workspace.json` `attachmentsFolder`, else Obsidian's
  `attachmentFolderPath`, else `attachments/`) under the file name. Bytes with the same SHA-256 are
  stored once. `.lydie/attachments.json` holds the rows. Purge deletes the file when no row uses it.
- **The vault's own files** (`vault-files.ts`): every image, PDF, recording and document of a known type
  outside hidden folders and `exclude` has an attachment row too (a derived id, no page, up to
  512 MB). `.lydie/attachments.json` gets no record until someone changes one, so opening a vault
  writes nothing. They are found after the index (awaited unless `indexInBackground`) and after
  watcher batches that name anything but notes; an unchanged file (size, mtime) is not read
  again. A row is called by its path where another file has its name. Exports leave them where they
  are (`Blob.folder`). A relation or files property that links one keeps the link as text: its id
  follows its path. Tests: `vault-files.test.ts`.
- **`.lydie/`**: `workspace.json` (version, workspaceId; written on first open), `ids.json`,
  `order.json`, `trash.json`, `attachments.json`, `staging/`. All small and vault-relative.
- **Writes** are atomic (hidden temp file + fsync + rename); leftovers of a crash are deleted on open.
  In local mode the bridge empties the upload queue once an operation's files landed.
- **Paths** (Windows, `node-files.ts` and `paths.ts`): keys, links and `.lydie/` hold
  folder-relative paths with forward slashes on every OS; OS paths are made only in
  `nodeVaultFiles` (`join(root, key)`). Watcher
  paths go through `relativeKey`, confinement through `isInside` (case-insensitive on Windows,
  another drive or share is outside, `\\?\` prefixes read as plain paths); both take a path
  module, so `windows-paths.test.ts` checks the Windows rules with `path.win32` on any OS. On
  Windows, paths from `.lydie/` refuse names Windows would read as another file (`:`, device
  names, trailing dot or space; `isPlainRelativePath`), and watcher paths with `:` are ignored. A folder's identity
  (database, MCP token, chats) is `canonicalFolder`: the native real path on Windows, so `c:\notes` and
  `C:\Notes` are one folder. Renames and deletes in the folder (`retryLocked`) are retried for about
  a second on Windows while another program holds the file (EBUSY, EPERM, EACCES). The watcher
  (`native-watch.ts`, also the desktop app's own, as `@lydie/bridge-fs/native-watch`) uses
  @parcel/watcher's `windows` backend there, so it never probes for Watchman, and keeps a folder's
  subscription until the process ends: ending one can crash it (parcel-bundler/watcher#262). Never
  call the library's `unsubscribe` directly. After the library reports an error (it may have
  ended the subscription), the watcher passes the error on, which asks the bridge for a rescan,
  and subscribes again, backing off to one try every 30 s while that fails. Once it listens again
  it passes the error on once more, so a rescan covers what changed in between.

## Databases (`databases.ts`)

- A database is a folder plus `<Folder>/<Folder>.base` (contract's `toBase`/`fromBase`), which is
  where Lydie writes one, or a file kept elsewhere (below). A database
  created in Lydie is a folder only (no `<Folder>.md` unless it gets a body); its id goes to
  `.lydie/ids.json` and to `lydie.id` in the .base file.
- **Write:** on every `database.changed` (and when the folder moves or is restored), the bridge
  renders the file with `toBase` and writes it only if the text differs; unknown keys round-trip via
  `config.extra`. Renaming the folder renames the file, rewrites `file.inFolder(…)`, rewrites
  `![[X.base]]` embeds in other files, and the rows whose relation/file values point into it.
  `database.delete` moves the file to `.trash/<Folder>/`; `database.restore` writes it again.
- **Files kept elsewhere** (`basePaths`, `adoptBase`): a `.base` file anywhere else, under any
  name, whose filter names a folder (`baseTargetOf`: the contract's `baseMembership`) makes that
  folder a database when it has no file of its own; the first by path wins. The target is the
  live folder its `lydie.id` names, else the one its filter names. The bridge reads and writes
  it where it is and never moves, renames or duplicates it: `basePathOf(entry)` is the one place
  that says where a database's file is. The map is in memory (every open finds the files
  again) and follows moves made in Lydie (`rekey`). `<Folder>/<Folder>.base` appearing replaces
  it. `syncBases` places every file of a rescan before giving a database up, so a file moved
  between folders keeps its database. Embeds of such a database (`![[Books.base]]`) are not
  rewritten when its folder is renamed, since they name the file; one whose file name is not the
  folder's title does not resolve in Lydie (links resolve by title).
- **Read** (open, watcher, full rescan): a folder whose `<Folder>.base` exists (or, after a rename by
  another program, the file named after the folder it still names, with the folder's document
  in `lydie.id`) is a database. The file is
  applied with `fromBase` (+ `.obsidian/types.json`) and `database.setDefinition` when it differs
  from the database; native keys win. A file seen for the first time gets property/view ids derived
  from the document id (no write, so a pristine Obsidian vault stays byte-identical and a rebuild
  gives the same ids); ids minted for things added later in Obsidian are written back. A database
  whose file is gone becomes a page again (`database.delete`). A `.base` file that names no folder
  (a base over tags) is ignored. A file Lydie wrote whose filter names another folder than its
  database's (the folder moved in another program) is written again.
- **Row values:** frontmatter ⇄ `properties` through `fromFileValue`/`toFileValue` for relation and
  files properties (`"[[Path/Title]]"` ⇄ ids; unresolved links stay as written). Other types are the
  frontmatter values as they are (option names, numbers, dates, lists). After a rescan that adds
  or moves documents, and after Lydie creates or moves one, `resolveRowLinks` resolves values that
  are still links (`doc.setProperties` as the bridge), so a row read before its target existed
  catches up (Obsidian's rule: a link to nothing resolves once a note of that name appears). Which
  rows hold such values, and the file name each waits for, is kept from every operation's events
  (`rowLinks`, built from the rows the first time; dropped on `database.changed`), so only rows
  naming an arrived document are read. Bare titles resolve through an index of entries by file name.
- **Ids are the truth, paths a rendering of them** (lydiehq/lydie#123). Whenever documents move
  (rename, move, a folder or collection with them, restore from the trash, a move by another
  program or while closed), `relinkRows` writes the relation and file values of every row that
  points at them (moved rows too) from the ids: only frontmatter, nothing when the text is the
  same. On a move in Lydie this runs before body links are rewritten (`rewriteLinksTo`), whose
  read-back would otherwise take a stale path for the value. Reading back a file the bridge wrote
  (`landed`, `applyContent(…, own)`) never replaces ids: a value the file holds as rendered from
  them, or with links to nothing in their place (another program's stale edit merged into the
  write), keeps the ids and the file is written again (`staleLinks`). Files edited elsewhere are
  read as written. Tests: `relations.test.ts`.
- **Two-way relations** (lydiehq/lydie#124): both ends of a pair agree in the database and in
  both files, whatever wrote the value. The rule is the runtime's ("Two-way relations" in
  @lydie/runtime's AGENTS.md); the bridge only feeds it what files say and writes the files it
  changed:
  - Files edited elsewhere are applied with `doc.setProperties` and `doc.create`, which carry a
    row's change to the other end. The bridge writes no file for its own operations, so the rows
    they changed (`synced`, from its own `doc.propertiesChanged` events, less the rows whose file
    was just applied) are written at the end of the rescan, the write batch or the index
    (`flushSynced`).
  - When one rescan applies several rows whose two-way values changed (`relationEdits`), a link
    either of them lists is put back afterwards (`unionEdits`), so the result does not depend on
    the order the files were read in: an edge follows the file that changed it, and when both ends
    were edited, a link either still lists stays.
  - Open and rebuild (`reconcilePairs`, after `indexDatabases`): one read of each paired
    database's rows, `reconcileTwoWay` with `changed` = rows read from files whose two-way values
    differ from what the database held, then one `database.setValues { exact }` per database with
    the rows that change. So an edit made while closed drives the other end, a rebuild is a union,
    and pairs an older version left one-sided are repaired on the next open.
  - Unique ids that rows share (an older version gave every new row 1 under a key with a quote or a
    backslash) are made different after the index (`repairUniqueIds`, in `finishOpening`): the oldest keeps its
    number, and the files follow. The store's migration 14 leaves a folder's workspace to this.
  - Writing a row keeps the links its file has where they still name the same documents by
    Obsidian's reading (`fileProperties` with the file's frontmatter): a value that agrees is not
    rewritten (`Project: "[[Project X]]"` stays a scalar with a bare title), and a link added to a
    list leaves the other items as written. Stale paths are written anew from the ids.
  - Reading a relation value, a link's name prefers a page of the relation's database
    (`idForValue`), as the runtime does when a relation adopts values rows already hold.
  - A file deleted elsewhere is purged; the other end keeps its link (as Obsidian keeps a link to a
    deleted note, and as purging through the API does). Tests: `two-way.test.ts`.
- **Relation targets:** a .base file names a relation's target database by id. A database folder
  can have another document id here than in the file: it was indexed while another Lydie process
  was still writing the folder, or the folder was copied without `.lydie/`. When the id names no
  document, `retargetRelations` takes the folder whose own .base names it in `lydie.id` (or named
  it earlier this session: `baseAliases`, since writing a file back replaces its `lydie.id`), and
  the corrected file is written back. A database whose file names another id than its folder makes
  the .base files that relate to it be read again (`retargetTo`), so the order of reading does not
  matter. Tests: "relations follow …" in `databases.test.ts`.

## How it runs

- **Open** (`bridge.load()` reads `.lydie/`, `bridge.open()` starts the watcher, then indexes; what
  it reports meanwhile waits for the index on the queue, as one batch, so a change made while
  indexing is not missed; `status.watching` is true once both are done): scan, compare
  with `file_index` (mtime+size, then sha256), read what changed, pair
  vanished and new files by hash, id, then file id (renames while closed keep their ids), write the database directly
  in a few transactions, resolving links in memory with the runtime's own `resolveLink`.
  Closing meanwhile ends an index at its next step (`stopIndexing`): while files are read, and on
  a first open also between chunks. The file index is recorded last, so the next open reads again.
  It runs to the end when an operation waits for its file to be written.
- **Watch** (the port's `watch`, debounced; delete-only batches wait `renameWindowMs` for the other half
  of a rename): rescan the reported paths, pair renames by hash, then by id, folders by their
  contents, and apply the difference as operations by `BRIDGE_ACTOR` (`history: false`: journaled
  for session undo, never on an undo stack). The file index is recorded once per batch, after
  the operations.
  @parcel/watcher can lose an event, so the Node files ask for a rescan once the folder is quiet
  after a change, at most every 30 s (`watchSurely`, native-watch.ts, says how).
  One half of a move can be reported long before the other, and a scan lists folders one after
  another, so a file moved meanwhile can be found nowhere or twice. A document is purged, or a file
  that matches one becomes a new document, only after a scan of the whole folder that began when the
  old place was already empty (`mayHaveMoved`; the index does the same), and during which no folder
  changed (its mtime): else it scans again, ten times at most. An ordinary delete takes one scan. A note edited and moved before the bridge saw either, with no `id:` in its file,
  is recognised by its file id (`VaultStat.id`, kept in `file_index.hash` after the content hash)
  where the port has one and the file was edited in place; otherwise by its lines (`similar.ts`:
  half of them under the same file name, three quarters under another, and only one such file).
- **Operations → files**: the runtime's events port. For each touched document the bridge makes the
  files match the database, then resolves, so an operation completes when its files landed. Those
  tasks jump ahead of queued watcher batches; while a document has unwritten changes, a watcher
  batch never overwrites it from disk (and disk → database body updates carry `expectedVersion`).
- **Write batches**: operations that commit while earlier ones wait for the queue share one write
  (`handleEvents`). Documents are placed one at a time (`placeDoc`: create, move, rename, trash),
  then their rows are read in one go (no bodies when only properties changed: the file keeps its
  body), files are written 8 at a time (`WRITE_CONCURRENCY`), and the file index is recorded in
  one transaction. The database is read again after a write only when the file holds something
  else than it was written from (a merge, fitted line endings). A written file's hash is that of
  its text and its mtime and size come from the temp file, so nothing is read back.
- **Bursts of renames** (typing a title): the renames that commit meanwhile share the next write,
  which moves the file once to the last title. Links rewritten to a name that a later rename
  replaces keep pointing at their target (`keepTargets`), so the next move finds them.
- **Operations during a rescan**: one can commit between the rescan's look at a document and its
  change to it. Applying a file's content and purging a document are therefore one transaction each
  that first checks `pending` (`unlessPending`): if an operation's change is not written yet, nothing
  is changed, and writing it merges both or recreates the file. Never decide this by comparing the
  database with a parse of the file: they differ in rightful ways (key order, relation ids and
  links), and a wrong answer brings back a note someone deleted. After reopening nothing is pending,
  so the folder wins. A document whose file could not be written (the write failed) stays
  pending (`unwritten`) and is written again with the next write batch. A `.base` file that did
  not change since it was last read or written never replaces a definition that did
  (`agreedBases`). When both changed, they are merged three ways from what they last agreed
  (`merge-definition.ts`): by property and view id, the file's value where both changed one
  setting. A .base file that is not valid YAML changes nothing.
- **Writes no operation asked for** (rows after a two-way relation or a move, `Placed.tidies`) never
  make a file that is gone (`VaultFiles.replace`): another program deleted or moved it since the batch read it. They wait
  for the flush after the rescan that sees it (`missing`).
- **What the folder does not take** (read-only, held by another program, full, gone) stays in the
  database and is written with the next batch, and tried again after 5 s, then ever later up to a
  minute. `vault.unsaved` names the pages and why (`unsaved.ts`); the app shows it. Their file index
  rows are marked (`AHEAD`), so after a restart the database's version is merged with the file
  instead of being replaced by it; an older Lydie reads such a file again, as it did before.
- **A folder that is gone** (its disk taken out, moved as a whole) is not one whose notes were
  deleted: nothing is purged when the folder cannot be listed or holds nothing, not even `.lydie/`
  (`isHere`).
- **Own writes** are recognised by hash (the index is updated before the watcher reports them).
- **Writing over an external change** the bridge has not processed yet: three-way merge with the last
  agreed text (`merge3`); a true conflict keeps the disk version in the file, writes the other one to
  `<name>.conflict-<UTC time>.md` (indexed as a new document), and flags the document with
  `store.conflicts.set({ kind: "file", details: FileConflict })`. The merge is written back to
  the database (`landed`) through `unlessPending`, not counting the batch being written: if
  another operation committed on the document meanwhile, nothing is written back, the entry's
  agreed text goes back to what the database stood for, and that operation's write merges the
  file with it three ways.
- **Rename/move** rewrites links in other files (and relative links in the moved file) with
  `rewriteLinks`, touching only link bytes, after rows' relation values were written from their
  ids (see "Databases"). Body links are not rewritten after a move by another program (as in
  Obsidian); relation values are.

- **A move that finds nothing** (`relocate`, `moveToTrash` return false): another program moved the
  file since it was last looked for. The folder is scanned, the document is where that says, and
  the operation is placed again; what a whole scan does not find is written again.
- **A file is replaced only as it was read** (`writeIfUnchanged`): when another program wrote it
  meanwhile, it is read and merged again. Properties both sides changed merge by key, the body as
  text; only a property both changed differently falls back to merging the frontmatter's lines.

## Sync peer (`peer.ts`)

`bridge.attachPeer(onSettled, { mayEdit? })` is how a peer that keeps the workspace elsewhere shares the folder:
through the bridge, never beside it. `onSettled` hears the ids whose files, places or definitions
were just brought in step, whoever changed them. Links in documents `mayEdit` says no to are left
as they are when what they name moves. `run(task)` holds the queue and gives the task:

- `read(ids?)`: documents as the folder and the database last agreed on them, with the file's exact
  text. `busy`: an operation's files are not written yet.
- `apply(documents)`: makes documents be exactly as given (created, renamed, moved, written,
  trashed, restored), parents first. Files are written before the database, so text the database
  did not take is never mistaken for an operation's. Nothing is derived: no links, no relation
  paths in other files. It answers `busy`, `changed` (another program was first; its change is in
  the database now) or `applied`, and per document what landed.
- `setOrder(documents)`: sort keys for documents just indexed, directly. `keepConflict(...)`: a
  conflict copy, as for local conflicts; it resolves the copy's id. With a `title`, a document without files
  here has one too, at the top level.

While a peer is attached, or the folder was opened with `hasPeer` (which one that will have a peer needs,
since it is indexed before one can attach), and only then:

- A note another program moved while its folder stayed is still that note, by its `id:`; the folder
  it left becomes a new document (`splitNotes`). In local mode the file is the new document.
- What goes into the trash is looked at first, and after: edits, deletions and moves another
  program made in it that no rescan has seen (`absorbTrashed`, `adoptTrashed`), since none looks
  into the trash.

`@lydie/live-folder` is the peer; its fuzz is the test of all this.

## Open documents (S2)

`bridge.openDocument(id, { getDoc, applySteps, onConflict?, onClosed? })` returns `{ source, save, close }`.
The editor loads `parse(source)`, calls `save(doc)` to write (splice-preserving `save` against the
last agreed text, then `doc.updateBody` with `history: false`). When the file changes (another
program, an agent's operation), the bridge calls `getDoc()`, runs `reconcile`, and calls
`applySteps(steps)` (ProseMirror replace steps, apply in order). On a conflict the editor's version
goes to the conflict copy, `onConflict` fires and the steps bring the editor to the disk version.

The session keeps the parse of the last agreed text (each `save`'s verification parse) as the
next save's original, so a save parses only what it wrote.

Several editors (windows) can have one document open: each has its own session, a save by one
reaches the others as steps, and `close` ends only its own. Once the file is deleted or the
document purged (`onClosed("deleted")`) a session's saves write nothing.

Ordering over the vault service (LYD-254, `serve.ts`):

- Each "steps" event carries `version` (1, 2, … per session) and `basedOn`, the `seq` of the
  `updateDocument` the steps were computed against.
- Updates and saves may carry `seq` (increasing) and `version` (the last steps event applied to
  the doc). An update older than the last steps event is dropped. A save like that writes nothing
  and returns `stale: true`.
- Clients that send neither field get the old behaviour.
- Patches (`DocumentPatch`): instead of the whole document, an update or save may send the
  top-level blocks that changed since update or save `base` (`from`, `to`, `content`, `count`).
  Main applies one only when its copy is exactly that document: no steps sent since and no update
  dropped. Otherwise the update is dropped and the save answers `stale`; the client then sends the
  whole document. Typing in a 2,000-block note sends about 200 bytes per pause instead of 1.2 MB.

## From a database (`from-database.ts`)

A workspace that lived only in a database (the browser's, before it was a folder) moves into an
empty folder: `writeFolderFrom` writes the live documents with the workspace export (ids in
`id:`, `.lydie/` as the export writes it), the trash as the bridge keeps it (each trashed subtree
under `.trash/` with its roots at the top, every document in `.lydie/trash.json`, roots with
`parentId` and `sortKey`, its ids and order merged into `ids.json` and `order.json`), and the
snapshots into `versionFiles`. A vault then indexes the folder, and `finishFolderFrom` checks it
against the database (ids, parents, titles, trashed or not, properties, bodies, live order; a
title only as the folder format writes it: `fileNameFor`, a "Name 1" for a taken name) and throws
`FolderMismatchError` on a difference; it then copies favorites, threads and the named window layouts.
Activity and undo history stay behind. The caller keeps the database until this resolves, and
starts again from an empty folder after an interruption (`from-database.test.ts`).

## Exports

File names (`fileNameFor`, `uniqueName`, `compareNames`, `titleOf`), `baseDefinitionOf`,
`baseFileFor` and the frontmatter of new files come from @lydie/contract's folder format, which
workspace exports also use, so the two cannot drift. `exportsTo(dir, name)` is the runtime's
`Exports` port for hosts that cannot ask where to save (the CLI: the current directory);
`openVault({ exports })` passes a port to the runtime (the desktop app's save dialog).
An export of a folder takes from it what the database does not hold (`Blob.folder`): front matter
that is no property, files where they are, folders without a note, and settings, Obsidian's
included. `.obsidian/` itself is left out: plugins keep keys and tokens there.
`src/export.test.ts`: an export equals the vault folder byte for byte and reopens as the same
workspace; the zip has the same entries; links to files by id (hosted bodies) become the files'
paths and resolve in the reopened vault.

## Tests and tools

```bash
bun --filter=@lydie/bridge-fs run test     # write, index (rebuild rule, help-vault no-op if
                                            # downloaded), external (rescan + real watcher), merge,
                                            # crash (child process killed before rename), converge,
                                            # files (port contract), memory (bridge on memory files),
                                            # close (nothing held once closed; Windows shows it)
bun --filter=@lydie/bridge-fs run bench    # 10k generated notes + Obsidian help vault
```

The help vault is @lydie/markdown's corpus cache (`bun --filter=@lydie/markdown run fetch-corpus`).
`converge.test.ts` interleaves operations and edits by another program (with and without the real
watcher) and checks that every edit is on disk and that database and folder agree.

## Known limits

- Frontmatter links and relation values are indexed as links with `sourceProperty` (LYD-201;
  `INDEX_VERSION` "b4"). A relation keeps its target while that document is in the trash.
- Rows in the trash are not relinked when their targets move; restoring one writes its values
  again. A rebuild (database deleted) can only read relation paths as the files have them.
- A trashed database comes back from a rebuild as a database (`indexTrashedDatabases`, LYD-214).
  One whose .base file is kept outside its folder comes back as a page, and restoring a
  trashed one after a restart writes `<Folder>/<Folder>.base` beside the file kept elsewhere.
- The bridge no longer trims the upload queue: local stores keep none (LYD-169).
- A first index parses Markdown on up to 4 threads, but the database writes stay in one: the full
  multilingual help vault (6.5k files, 35 MB) takes ~8 s cold; 10k small notes ~2.2 s; warm
  reopen <0.4 s. Watcher batches and rescans extract in the calling thread.
- A document whose operation committed but whose file was not written before a crash is dropped on
  the next open (the folder wins).
- Another process (the CLI) on the same folder has its own database; both see each other's writes
  as external changes.

## Folder settings (LYD-265, `settings.ts`)

- `FolderSettings`: `attachmentsFolder`, `exclude`, `linkFormat` ("wiki" | "markdown"), `linkPath`
  (shortest | relative | absolute), `newNoteLocation` (root | current | folder), `newNoteFolder`
  and `versionHistory` (snapshots | git | off; see "Version history").
- They are stored in `.lydie/workspace.json`. Unset values come from the folder's `.obsidian/`
  settings (read-only), then from `DEFAULT_SETTINGS`.
- `vault.settings()`, `vault.setSettings(patch)` (each field replaces; null resets; `checkPatch`
  throws `SettingsError` naming the field) and `vault.onSettings(listener)`.
- On the vault service: requests `settings` and `setSettings`, stream `settings`.
- A new attachment folder or exclude list rescans the folder (`bridge.setExclusions`). Excluded
  notes leave the index; their files are untouched, and they come back with the same ids.
- `bridge.linkFormat` (option `linkFormat`) is the format for new links. Frontmatter relation and
  file values stay `[[wikilinks]]`, which are the only links Obsidian resolves in properties.

## Indexing cost (round 7)

- The index writes each 500-file chunk with the store's bulk methods, and records the file index in
  one transaction. Before, it ran about 7 statements per note (each a round trip to the database
  worker) and one transaction per file.
- `IndexReport.treeMs`: when the tree was in the database.
- 10k generated notes: cold open 9.6 → 2.8 s (tree 1.8 → 0.47 s); reopen with nothing changed
  171 → 132 ms; reopen with 1% changed 230 → 179 ms. Help vault (all languages): cold 19.6 → 12.4 s.
- Extraction runs on threads (`extract-pool.ts`, LYD-199): parsing was 9.5 of the help vault's
  14 s, and in the desktop app it held Electron's main process (every window's requests) for up to
  0.9 s at a time. A pool of min(4, cores − 1) `worker_threads` extracts bodies in jobs of 100, up
  to 3 chunks ahead of the chunk being written; the calling thread keeps link resolution, the
  writes and their order. Bodies under ~25 ms of parsing (64 KB, counting 100 per body) stay in the
  calling thread. A job no thread did (none starts, as in Node without TypeScript; one fails) is
  extracted in the calling thread: same result (`extract-pool.test.ts` compares both on a varied
  corpus and the help vault).
- `bench` reports the event loop's longest gap while indexing. Help vault cold: 14.2 → 8.0 s,
  longest gap 895 → 63 ms; 10k notes (background): 3.5 → 2.2 s, 236 → 75 ms. In the desktop app
  (help vault): indexed in 11.9 → 6.1 s, longest wait of a window's request 635 → 63 ms.

## Version history (`version-store.ts`, `git-versions.ts`, wiring in `open-vault.ts`)

The vault gives the runtime one `Versions` port (plan §4, "One mechanism per job"); the
`versionHistory` folder setting chooses what answers it. `vault.versionHistory()` is what is in use.

- **snapshots** (default): @lydie/runtime's `createSnapshotVersions` over `createFileVersionStore`.
  Files live beside the database, outside the folder (Node: `<database path without .sqlite>.versions/`:
  `<doc id>.json` and `<doc id>/<version id>.md`), so they are never notes, are not synced by
  iCloud or Dropbox, and survive a rebuilt database. The CLI and MCP server have their databases in
  the system's cache folder, which it may empty, so their snapshots and `.device.json` are in
  `keptDataDir()` (`kept-data.ts`; moved there on open, merged when an older version wrote to the
  old place since). A purged document's versions are deleted.
  Every body save records a version, so the store writes a document's files at once only when
  they were not written in the last 30 s; later saves wait in memory (`list` and `read` see them)
  and are written together every 30 s and on close (`flush`). A crash loses only those: the note
  is in the folder, and its next save records it as `before_write`.
- **git**: `openGitVersions`. The folder is the working tree (its own repository, or a folder of a
  larger one). Lydie only adds commits; it never pulls, pushes, rebases or resets.
  - A checkpoint is `git add -A` and a commit of the folder, and nothing outside it (`--` with
    the folder's pathspec; `.lydie/staging/` and atomic-write temp files are excluded). It follows
    60 s after the last change (any operation or outside edit; at least every 10 minutes while
    changes go on), before and after a restore, and when the vault closes.
  - Commits carry `Lydie-Kind` (auto | restore), `Lydie-Actor` (one per actor ref) and
    `Lydie-Restored-From` trailers. Other commits are listed as `external` with their subject and
    author as `label`. Versions follow renames (`git log --follow`). A version is the file's body
    at that commit; frontmatter stays what the file has now, and so do line endings
    (`withEndingsOf`): `core.autocrlf` commits LF for a file that is CRLF on disk.
  - The user's git identity is used. Only without one do commits get `Lydie <lydie@localhost>`.
    Hooks are skipped (`--no-verify`). No checkpoint while the repository is mid-merge, rebase,
    cherry-pick, revert or bisect, or on a detached HEAD.
  - git runs with `LC_ALL=C`; decisions come from exit codes and machine formats only.
  - Turning the setting on (`setSettings`) fails with `SettingsError` when git is not installed,
    and makes the folder a repository if it is not in one. Opening never does: a folder set to git
    without a repository (or without git on this device) uses snapshots and reports the reason.
- **off**: nothing is kept; the operations answer with no versions.
- Not built: push/pull to a remote (that would be a peer, plan §4).
- Tests: `versions.test.ts` (both providers through `openVault`; git tests skip without git).
