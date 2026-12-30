# AGENTS.md - @lydie/relay

The device side of a sync engine that keeps one Yjs document per page and sends it through a relay.
The relay stores and passes on bytes it cannot read. Not wired into the apps yet.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract` (file names), `@lydie/markdown`, `@lydie/editor` (its schema).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- What `src/index.ts` exports runs in a browser: no `node:*`, `Buffer` or `setImmediate` without a
  fallback. Node-only code goes in `src/node.ts`.
- `protocol.ts` and the tags and deflate dictionary in `seal.ts` are the wire format. Stored updates
  use them too, so a change needs a new tag or message code, not a new meaning for an old one.
- A page's file text is a function of its document's state alone, so devices that hold the same
  state write the same bytes.
- Reading a document must not change it: y-tiptap deletes what the schema lacks, so `readEditorDoc`
  reads a copy.

## Public API

```ts
// @lydie/relay
new SyncClient({ seal?, note? })       // connect(transport), disconnect(), doc(id) opens a page, close(id),
                                       // ids(), has(id), bytes(id), note(id), compact(ids), presence(id, state),
                                       // whenIdle(), idle, state, seen, openCount;
                                       // change(id, fn) edits a page and leaves it as open as it was;
                                       // subscribe(fn): onRemote for any number of listeners;
                                       // onRemote, onGone, onRefused, onPresence
REMOTE                                 // the Yjs origin of updates that came from the relay
webSocket(url, meter?): Transport; meter(frames?): Meter; Transport, Handlers, Link, Meter
encode, decodeClient, decodeRelay, Reader, Writer; ClientMessage, RelayMessage, Push, Item
squeeze, squeezeSnapshot, unsqueeze    // raw deflate with a preset dictionary, behind a one-byte tag
Seal                                   // what a device does to an update before it leaves
// A page: rich body, title, properties and the bytes of blocks written by hand
fromFile, applyFile, fileText, edit, title, setTitle, setProperty, fileNote, pageFile, fileTextOf
setFolder(ydoc, without)               // the page is a folder without a note while its text is `without`
readDatabase, writeDatabase, stableJson // a collection's definition, a key per property and view
editorSchema, readEditorDoc, toMarkdownDoc, FIELD, META, PROPERTIES, SOURCES
// Where pages sit: the interface, and the folder a set of places projects to
Place, Placement { all(), set(id, change), subscribe(fn) }, project, paths
// Its implementation as a shared tree document
TREE, treePlacement(client), place, placesOf, folderOf

// @lydie/relay/node
aesSeal(key): Seal                     // AES-256-GCM with one 32-byte key
```

## Tests

`bun run test` and `bun run typecheck` in this folder.
