# AGENTS.md - @lydie/live-folder

Keeps a cloud workspace as a folder of Markdown files on this computer, in step both ways: a folder peer on
the file bridge's queue (`FolderPeer`), the pages it works on behind a port (`Pages`), and that port over
the cloud of today (`CloudPages`: `@lydie/sync`, `@lydie/store` and the API). Not wired into the apps yet.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/bridge-fs`, `@lydie/sync`, `@lydie/store`, `@lydie/runtime`, `@lydie/markdown`, `@lydie/contract`.
`client/scripts/check-boundaries.ts` is authoritative and runs in CI. `src/` imports the bridge from
`@lydie/bridge-fs/browser`.

## Public API

```ts
CloudPages.open({ store, api, workspaceId, runtime, onError? }): Promise<CloudPages>
                      // store: the person's synced database; runtime: what the app gives its own runtime
materialise({ pages, files, workspaceId }): Promise<void>
                      // fills an empty folder; one that is the workspace's already stays as it is, one whose
                      // first copy was cut off is filled again; any other throws FolderNotEmptyError
new FolderPeer({ vault, pages, deletesAtOnce?, onManyDeleted?, onError? })
                      // settle(), settled, stop(), answerDeletes("delete" | "restore")
```

In this order: `CloudPages.open`, `materialise`, `openVault({ hasPeer: true })`, `new FolderPeer`. To end: the
peer, the pages, the vault, then the hosted parts.

## How it works

- `rows` has what the folder and the workspace last agreed on, per document. A turn is one task on the
  bridge's queue: it **captures** (where the folder differs from the agreement, someone changed it here),
  saves, and **applies** (where the workspace differs, the folder is brought to it).
- **A change to a file is the operation the app would run**: `doc.updateBody` with the agreed text as its
  base, `doc.rename`, `doc.move`, `doc.create`, `doc.delete`, `doc.restore`, `doc.setProperties`,
  `database.setDefinition`. They go through the operation log, so the server checks them as any device's.
- **One write**: an operation and the agreement it belongs to are stored in one transaction (`Pages.save`).
  An agreement older or newer than its operation does a change twice, or undoes it.
- **One edit of a page's text at a time.** While one is on its way (`awaits`) nothing is captured or written for
  that page. What is changed in its file meanwhile is found against the agreement afterwards. So time offline
  costs one queued edit for each page.
- **Bodies**: the `body_versions` stream says which version each page is at, and `/v1/documents/bodies` gives the
  text of up to 200 pages. The server's text is the truth: a file that was sent is written again when the
  server made other bytes of it, and that is not sent again, since the agreement is then the server's.
- **Files are the same on every device**: `id:` first, then a row's properties in its collection's order, then the
  others by name. Frontmatter the workspace cannot hold (nested values, comments) stays in that file only.
- A program that saves a file as it read it earlier does not take back what came since (`baseOf`).
- **Killed at any moment**: what is coming into the folder is stored before it is written (`Rows.coming`),
  an answer from the server is kept until the copy it calls for is stored, and a first copy has a marker.

## Rules

- A page the person may only view or comment on is put back, its edited text kept as a copy that stays on
  this device. So is an edit to a page in the trash.
- A page taken away goes to this device's trash, with edits not sent kept beside it. It comes back.
- A file moved to where other people could read it (or fewer) is put back: `keepsReaders`. Nothing done to
  files changes access.
- More than `deletesAtOnce` files gone at once are not deleted in the workspace before `answerDeletes`.
- A copy has an `id:` of its own, never the page's, and never one that follows from its path.
- An editor on this device writes into the live document, not through this package.

## Tests and tools

- `test/`: the peer on `MemoryCloud`, a workspace in memory that merges, refuses and writes Markdown its own way.
  `bun scripts/fuzz.ts --seeds=1-100` plays more of `test/fuzz.ts`.
- `scripts/live/` needs a running hosted core with its dev routes (`LYDIE_API_URL`) and is not in CI.
  Each device is a process, so that it can be killed.
  - `fuzz.ts --seeds=1-20 [--web]`: three devices, a browser, an agent. `LIVE_DEVICE=broken.ts LIVE_BREAK=base`
    (`agreed`, `refusal`) breaks a rule, and seeds have to fail.
  - `latency.ts`, `first-copy.ts`, `bytes.ts <folder>…`, `agent-same.ts`.
  - The browser needs `build:e2e:settings` of `apps/web`.

## Known limits

- Two SQLite databases on a device: the synced one and the folder's index. Each body is in both, and in `rows`.
- A collection's definition is sent whole, merged with what this device last had. One changed offline takes back
  what others changed in the same property or view, and trashes a property they added meanwhile.
- Properties are last writer wins, as in the app.
- Teamspaces and the private section are not told apart: their pages are all at the top level.
- A page renamed in the app leaves `[[Old name]]` in other pages' text, as it does on the server.
- A note deleted while its folder has pages in it becomes an empty page (its text is in the version history).
- Attachments are not in the folder. Comments, sharing and versions are not either.
