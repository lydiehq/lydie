# AGENTS.md - @lydie/relay

The device side of a sync engine that keeps one Yjs document per page and sends it through a relay.
The relay stores and passes on bytes it cannot read. In the apps only behind the web app's `?relay=`
switch, which builds for people do not have (`apps/web/AGENTS.md`).

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract` (file names), `@lydie/markdown`, `@lydie/editor` (its schema).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- `seen` is stored in the same write as the updates it counts, never ahead of them. Several tabs may
  share one storage, so a storage only adds: it never replaces a document by what one client holds.
- What the relay refused stays in the document, so it stays in the queue too: a later change builds on
  it, and would be unreadable for everyone else without it.
- What `src/index.ts` exports runs in a browser: no `node:*`, `Buffer` or `setImmediate` without a
  fallback. Node-only code goes in `src/node.ts`, what only a page has in `src/browser.ts`.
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
                                       // onRemote, onGone, onRefused, onPresence (one listener each);
                                       // subscribe(listener): ClientEvent state|remote|unsent|gone|presence;
                                       // unsent(id) counts changes not taken, refused(id), save()
SyncClient.open(storage, options)      // starts from what is stored, and stores what changes (every
                                       // 200 ms; `save()` now, as a page goes)
SyncStorage { load(): { seen, updates: StoredUpdate[] }, save(change: StoredChange) }
  // StoredUpdate { id, doc, update, unsent, note? }; StoredChange { seen, gone, add, sent }: all of it
  // is stored or nothing. memoryStorage() for tests
stayConnected(client, transport, { minMs?, maxMs? }): { wake(), stop() }   // connects again, with backoff
createRelayCollab({ client, user?, presenceMs? (100) }): RelayCollab
  // { open(id): RelayDocument, warm(id), status, setUser(user), leave(), close() }: what the app takes
  // from `@lydie/sync`'s Collab, over a client that the caller connects. A cursor goes out as a
  // squeezed y-protocols awareness update; `leave()` on pagehide takes it away for the others. A
  // released page is closed in the client once nothing of it is unsent.
RelayDocument { id, ydoc, awareness, state, loaded, hasBody(), body, whenSynced(ms?), release() }
  // state: offline|connecting|syncing|synced|unavailable. readOnly only once the relay has refused a
  // change: the protocol does not say beforehand who may write
REMOTE                                 // the Yjs origin of updates that came from the relay
webSocket(url, meter?): Transport; meter(frames?): Meter; Transport, Handlers, Link, Meter
encode, decodeClient, decodeRelay, Reader, Writer; ClientMessage, RelayMessage, Push, Item
squeeze, squeezeSnapshot, unsqueeze    // raw deflate with a preset dictionary, behind a one-byte tag
Seal                                   // what a device does to an update before it leaves
// A page: rich body, title, properties and the bytes of blocks written by hand
fromFile, applyFile, fileText, edit, title, setTitle, setProperty, fileNote, pageFile, fileTextOf
editorSchema, readEditorDoc, toMarkdownDoc, FIELD, META, PROPERTIES, SOURCES
// The workspace's tree and the folder it projects to
TREE, place, placesOf, paths, folderOf

// @lydie/relay/browser
indexedDbStorage(name): SyncStorage

// @lydie/relay/testing
new TestRelay(compactAfter?)           // a relay in memory, for tests: transport(user) in process,
                                       // serve(port?) over WebSockets; setReadOnly, setWritable, revoke, cut, restore

// @lydie/relay/node
aesSeal(key): Seal                     // AES-256-GCM with one 32-byte key
```

## Tests

`bun run test` and `bun run typecheck` in this folder. The real editor over a relay, in two browsers,
is `apps/web/e2e/relay.e2e.ts`: in `apps/web`, `bun run build:e2e` and then
`bun test --timeout 120000 ./e2e/relay.e2e.ts` (part of its `test:e2e`). `bun e2e/relay-typing.ts` there
prints the bytes and time per key.
