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
new FolderPeer({ vault, client, placement?, agreed?, onError? })
                      // settle() resolves once folder and pages agree; settled; stop()
materialise({ client, files, workspaceId, placement? }): Promise<Agreed>
                      // writes the workspace into an empty folder in one pass, without opening a page.
                      // Open the folder as a vault, then pass the result to FolderPeer as `agreed`.
```

- The first device opens its folder and starts a peer without `agreed`: everything in it is
  published. Another device materialises, opens the folder, and starts a peer with `agreed`.
- `Placement` (`@lydie/relay`) is where pages sit: `all()`, `set(id, change)`, `subscribe(fn)`. The
  peer knows nothing of what is behind it; the default is `treePlacement(client)`. What `all()`
  says is followed, also when it is not what was `set`.

## How it works

- `agreed` holds each document as the folder and the workspace last agreed on it. A turn is one
  task on the bridge's queue. It first **captures**: where the folder differs from `agreed`, that
  difference was made here, and is written into the page (`applyFile` from the agreed text) and
  its place. Then it **applies**: where the workspace differs from `agreed`, the bridge is handed
  the documents as they should be (`PeerFolder.apply`). Local changes go first, so one made while
  remote ones arrive is shared, never undone.
- While an operation's files are still to be written nothing is captured or placed: half of a
  change would be shared.
- Titles are shared as people gave them, `agreed` has the file's name. Two pages called "Plan" are
  "Plan" and "Plan 1" on every device, and nobody shares the number as a rename.
- What the folder refuses (`refused`) is asked again only after something in the folder changed.

## Rules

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
  to a conflict copy (`PeerFolder.keepConflict`), which is a page like any other.

## Tests and tools

- `test/relay.ts` is a test double of a relay, `test/device.ts` a device (a vault from `openVault` on
  memory files, or a folder on disk), `test/fuzz.ts` the run: three devices, random operations,
  edits by another program and time offline; at the end the folders are compared byte for byte.
- `bun scripts/fuzz.ts --seeds=1-60 --steps=80 [--disk] [--log]`: zero failures is the bar. A seed
  gives the same choices every time, not the same timing, so one that failed may need a few runs.
  Run it through `scripts/heavy.sh`.

## Known limits

- `agreed`, the pages and what is still to be sent are in memory: a restart is a new device.
- A folder with documents in it cannot join a workspace that has some; only an empty one can.
- Attachments, settings and a `.base` file kept outside its folder are not shared.
- Links are shared as text. When two devices rename one page at once, a link may keep the name that
  lost, and a link added to the old name on a device that had not heard of the rename keeps that.
- Between the bridge's last look at a file and the rename that replaces it, another program's
  write is lost. No file system offers the two as one step.
