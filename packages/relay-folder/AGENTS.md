# AGENTS.md - @lydie/relay-folder

Keeps a folder of Markdown files (through `@lydie/bridge-fs`) and the pages a `SyncClient` holds
(`@lydie/relay`) in step. Not wired into the apps yet.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/relay`, `@lydie/bridge-fs`, `@lydie/store`, `@lydie/contract`, `@lydie/runtime`,
`@lydie/markdown`. `client/scripts/check-boundaries.ts` is authoritative and runs in CI. `src/`
imports the bridge from `@lydie/bridge-fs/browser`, so it runs where the bridge does.

## Public API

```ts
new FolderPeer({ vault, client, placement?, agreed?, paceMs?, onError? })
                      // settle() resolves once folder and pages agree; settled; stop()
materialise({ client, files, workspaceId, placement? }): Promise<Agreed>
                      // writes the workspace into an empty folder in one pass, without opening a page.
                      // Open the folder as a vault, then pass the result to FolderPeer as `agreed`.
```

- The first device opens its folder and starts a peer without `agreed`: everything in it is
  published. Another device materialises, opens the folder, and starts a peer with `agreed`.
- A device that starts again opens its client from its storage (`SyncClient.open`) and the same vault,
  and passes no `agreed`: what they agreed on is in the client's storage.
- `Placement` (`@lydie/relay`) is where pages sit: `all()`, `set(id, change)`, `subscribe(fn)`, and
  if it can say so `ready()` and `mayPlace(id)`. The peer knows nothing of what is behind it; the
  default is `treePlacement(client)`. What `all()` says is followed, also when it is not what was `set`.

- Open the vault with `hasPeer: true`. Without it a note moved out of its folder while the app was closed
  becomes a second page with the same text.

## How it works

- `rows` has what is known of each document (`Row`): `shared`, as the folder and the workspace last
  agreed on it; `emptied`; `taken`, no longer this device's to read; `local`, only here. A turn is one
  task on the bridge's queue. It first **captures**: where the folder differs from that, that
  difference was made here, and is written into the page (`applyFile` from the agreed text) and
  its place. Then it **applies**: where the workspace differs from it, the bridge is handed
  the documents as they should be (`PeerFolder.apply`). Local changes go first, so one made while
  remote ones arrive is shared, never undone.
- **An editor on the same device** writes into the client's document. That is the page, and the peer
  follows it (`local`) as it follows the others; an edit made in the file goes into the same document. The
  editor's pool owns an open page and the bridge only writes its file: never open a page through the
  bridge (`openDocument`) that is open there too.
- **A page that keeps changing** is written after a while (`paceMs`, `PATIENCE`), the longer the more it
  takes. Only its text may wait: when places changed everything is written, since a page under one that is
  not there yet is refused. `settle()` waits for nothing.
- While an operation's files are still to be written nothing is captured or placed: half of a
  change would be shared.
- Titles are shared as people gave them, `rows` has the file's name. Two pages called "Plan" are
  "Plan" and "Plan 1" on every device, and nobody shares the number as a rename.
- What the folder refuses (`refused`) is asked again only after something in the folder changed.
- **Killed at any moment** (`rows.ts`), a device must not take a change for a new one, or it is made
  twice. So `rows` is stored by the client (`SyncClient.keep`) in one write with the pages, a change is
  sent only once it is stored (`client.storesFirst`), and what others wrote is stored, with a note that
  it is coming, before it goes into the folder. A row must be set in the task that changes its page.
- The bridge's own last agreed text is no substitute for the one in `rows`: the bridge brings it up to
  the file as it opens, before the peer can see what another program changed meanwhile.

## Rules

- **What this device may not change is put back.** Without `mayWrite` for a page, or `mayPlace` for
  where it sits, a change made here is not pushed: the folder goes back to the page. An edited text
  is kept as a conflict copy first. Links in such a page are not rewritten by a rename here.
- **Copies of edits to pages it may not write stay on this device** (`local`, `copy`): shared, they would
  show others what someone tried in a page, or the text of a page they may not read. The copy of
  a clash in a page it may write is a page like any other.
- **Refused edits** come back from the client: the edit becomes a copy, and the file follows the page
  once the relay's is here. Nothing is done with a page while `client.awaits(id)`.
- **A page that cannot be read** (`client.isUnreadable`) keeps the file it had. It still moves with its
  place, and what someone writes in its file waits. One that never had a file here gets none.
- **A page made here that the relay does not take** stays in the folder as `local`. `unplaced` is tried
  again when places may be set, `refused` when the file or the level changes.
- **A page taken away** goes to this device's trash, and only there, after the pages under it have moved
  out. It comes back when access does.
- **A page and its place are one push**, all or nothing, together with the moves into it.
- **A page the relay has is never made from its file**: two documents of one text add up. With no
  agreement on it the page wins, and a file that differs is kept as a copy.
- **Derived edits are made once.** Links in other notes are rewritten by the device that made the
  rename; the others get that as text. A `.base` file names its folder, so its text is not shared:
  the definition is (`writeDatabase`), and every device writes the file for where it has it.
- **Every live note has `id:`** in its frontmatter, written by the device that first shares it.
- **The trash is each device's own**: the same notes with the same content, at the paths they had
  there. An edit to a page someone else trashed goes into the trashed file; it does not restore.
  Deleting for good, on this device, leaves the others' trash alone.
- **A note deleted by another program** is trashed on every device, this one too. When its folder
  has documents in it, the folder stays without the note, unless someone else edited the note:
  then it is back.
- **A clash** (`applyFile` says `conflict`): the page keeps the others' version, this device's goes
  to a conflict copy (`PeerFolder.keepConflict`).

## Tests and tools

- The relay is `TestRelay` (`@lydie/relay/testing`). `test/device.ts` is a device (a vault from `openVault` on
  memory files, or a folder on disk), `test/fuzz.ts` the run: three devices, random operations,
  typing in an open page, edits by another program, time offline and restarts, half of them killed before what was still to
  be stored was; at the end the folders are compared byte for byte.
- `bun scripts/fuzz.ts --seeds=1-60 --steps=80 [--disk] [--log]`: zero failures is the bar. A seed
  gives the same choices every time, not the same timing, so one that failed may need a few runs.
  Run it through `scripts/heavy.sh`.
- `test/editor.test.ts`: an editor's pool and a folder over one client.
- `bun scripts/keystroke.ts`: the CPU time a key of someone else's costs in a 2,000-block page.

## Known limits

- A page whose trashed file is missing after a kill is written to the trash again, since nobody can say
  whether it was deleted for good. After a clean stop it counts as deleted for good.
- Killed between writing a conflict copy and storing that it did, a device makes the copy again, and one
  that was to stay here is shared.
- Every page made here is a push of its own, so publishing a large folder is as many pushes as it
  has pages.
- With the tree document one refused place takes back every place change still waiting, since they are
  in one document. The peer offers new pages again; moves are undone.
- A guest, who has pages and no tree, gets no folder.
- A folder with documents in it cannot join a workspace that has some; only an empty one can.
- Attachments, settings and a `.base` file kept outside its folder are not shared.
- Links are shared as text. When two devices rename one page at once, a link may keep the name that
  lost, and a link added to the old name on a device that had not heard of the rename keeps that.
- Between the bridge's last look at a file and the rename that replaces it, another program's
  write is lost. No file system offers the two as one step.
