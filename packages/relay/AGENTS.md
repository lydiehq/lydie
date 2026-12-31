# AGENTS.md - @lydie/relay

The device side of a sync engine that keeps one Yjs document per page and sends it through a relay.
The relay stores and passes on bytes it cannot read. In the apps only behind the web app's `?relay=`
switch, which builds for people do not have (`apps/web/AGENTS.md`).

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract` (file names), `@lydie/markdown`, `@lydie/editor` (its schema).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- What `src/index.ts` exports runs in a browser: no `node:*`, `Buffer` or `setImmediate` without a
  fallback. Node-only code goes in `src/node.ts`, what only a page has in `src/browser.ts`.
- A document's kind is in its id (`kinds.ts`): a bare id is a page, `threads:<page>` its comments, a
  log. A kind says which level it takes to write it. Page ids are `[A-Za-z0-9_-]`, 128 at most.
- `foldThreads` is a rule every device applies alike to stored records. A change to it changes what
  people see of threads that exist, so it needs a new record op, not another reading of an old one.
- Never take a refused edit back by hand: the client drops its copy and fetches the document. Whoever
  holds the old `Y.Doc` may type on until the new one is here; that is handed back too (`follows`).
- `seen` is stored in the same write as the updates it counts, never ahead of them. Several tabs may
  share one storage. Each has its own changes to send, so a storage only adds: it never replaces a
  document by what one client holds, and never forgets what another has not sent. An owner per storage
  would need every other tab to work through it, and a tab that is closed as it types has no time to
  hand anything over.
- What is stored of a document is at every moment what the relay has of it up to `seen`, plus what
  waits to be sent. So a refused edit leaves the storage when it is refused, not when the relay's copy
  arrives, and updates that come in between are stored although the client skips them.
- `protocol.ts`, the tags in `seal.ts` and `dictionary.ts` are the wire format. Stored updates use them
  too, so a change needs a new tag or message code, not a new meaning for an old one.
- In a message or a stored object a document's id (`Writer.id`) and a person's (`name`) are spelled out
  once and are numbers after that. Read them back in the order they were written.
- What a device lacks when it connects comes in parts (`sync`, `more`). It may write once it has the
  last, and one that was cut off says how far it came (`partly`) and goes on from there.
- No message may be larger than `MAX_MESSAGE_BYTES`, and no push have more parts than `MAX_PUSH_PARTS`
  and `MAX_PUSH_RECORDS`, or the relay hangs up and the device sends it again for ever.
- `Reader` throws on whatever is not a whole number in range. Decide nothing by a number that did not
  come through it.
- `seen` and the numbers of records are numbers of the relay's `history`. When `sync` has a `from` below
  what `hello` said, the relay lost what came after it: the client stores the lower number and the new
  history in one write, and sends every page it may write and its own comments again.
- An update that cannot be read is its own document's trouble: `seen` moves on, the page is marked
  (`isUnreadable`) and read-only, no snapshot is made of it, and it ends with a copy that can be read.
- Nothing is inflated without a limit (`seal.ts`). What the sender may not exceed is refused there too.
- A closed page is its parts as they arrived. They are inflated when something reads the page, so that
  is when a bad one is found.
- A cursor carries no name: the relay says whose connection it is, and the app how to show them.
- A page's file text is a function of its document's state alone, so devices that hold the same
  state write the same bytes.
- Reading a document must not change it: y-tiptap deletes what the schema lacks, so `readEditorDoc`
  reads a copy.
- Writing a page from a text touches only the blocks that changed (`around.ts`). A block made anew takes
  with it what someone else types in it meanwhile, and one with something the schema lacks loses that.
- `TestRelay` is another program than the relay it stands for. What it is taught here has a scenario
  that also runs against that one.

## Public API

```ts
// @lydie/relay
new SyncClient({ seal?, note?, model?, maxMessageBytes? })
SyncClient.open(storage, options)      // starts from what is stored, and stores what changes (every
                                       // 200 ms; `save()` now, as a page goes)
  // state: offline | connecting | online | signed-out | no-access
  // connect(transport), disconnect(), whenIdle(), idle, seen, openCount
  // doc(id) opens a page, close(id), ids(), has(id), copy(id), note(id), compact(ids), presence(id, state)
  // change(id, fn) edits a page and leaves it as open as it was; awaits(id): its copy was
  //   dropped and the relay's is not here yet; isUnreadable(id): it has an update nobody here can read
  // level(id): Level | null (null: the relay has not said), mayWrite(id), raise(id, model), tooOldFor(id)
  // atomic(run): all of its changes are stored or none, also when they are sent after a restart
  // append(logId, { op, target, payload }), records(logId), drafts(logId): records not stored yet
  // storesFirst (false): a change is sent only once it is stored; the folder peer sets it
  // keep(key, value), takeKept(prefix): what goes with the documents, stored in one write with what
  //   changes in them in the same task
  // unsent(id): how many changes to a document, of any kind, the relay has not taken
  // subscribe(listener): ClientEvent; or one listener each: onRemote, onGone, onPresence, onTooOld,
  //   onSnapshotRefused, onStopped,
  //   onRefused(refusals): what was lost, to a refusal or with access: keep it as a conflict copy,
  //   onReload(ids): the Y.Doc is dead, call doc(id) again
ClientEvent                            // state | remote | local | unsent | gone | refused | reload | level | too-old |
                                       // unreadable | snapshot-refused | stopped | presence | left
Refusal, Reason                        // "forbidden" | "too-old" | "fenced" | "invalid" | "atomic"
SyncStorage { load(): Stored, save(change: StoredChange) }   // all of a change or nothing; memoryStorage()
stayConnected(client, transport, { minMs?, maxMs?, heartbeatMs? (20 s, 0: off) }): { wake(), stop() }
                                       // connects again with backoff; not from signed-out or no-access,
                                       // until wake()
createRelayCollab({ client, user?, person?(id), presenceMs? (100) }): RelayCollab
  // { open(id): RelayDocument, warm(id), status, setUser(user), leave(), close() }: what the app takes
  // from `@lydie/sync`'s Collab, over a client that the caller connects. `person`: how
  // to show whom the relay names; `leave()` on pagehide takes it away for the others. A
  // released page is closed in the client once nothing of it is unsent.
RelayDocument { id, ydoc, awareness, state, loaded, hasBody(), body, whenSynced(ms?), release() }
  // state.status: loading (a device that never reached the relay, while it connects) | offline |
  //   connecting | syncing | synced | unavailable | auth-expired
  // state.readOnly from the relay's level, before anything is typed; state.replaced: open it again
REMOTE                                 // the Yjs origin of updates that came from the relay
LEVELS, atLeast, kindOf, threadsOf, docsOf; Level, Kind
foldThreads(records): Thread[]; mayChange, redact; LogDraft, LogRecord, LogOp, Thread, Comment
webSocket(url, { token?, counts? }): Transport   // `token()` is asked before every connection and sent
                                       // first, as text; null: signed out; throws: tried again
heartbeat(transport, { everyMs, answerMs?, maxAnswerMs? }): Transport   // ends a connection gone silent
meter(frames?): Meter; Transport, Handlers, Link, Meter
CLOSE, MAX_MESSAGE_BYTES, MAX_PUSH_PARTS, MAX_PUSH_RECORDS   // close codes and limits, for both ends
MODEL                                  // the newest document model
encode, decodeClient, decodeRelay, Reader, Writer; ClientMessage, RelayMessage, Push, Item, PageLevel
squeeze, squeezeSnapshot, wrap, unsqueeze(bytes, limit?)   // raw deflate with a preset dictionary, or not,
                                       // behind a one-byte tag
MAX_UPDATE_BYTES, MAX_COMMENT_BYTES    // once inflated
encodePresence, decodePresence         // where someone is in a page
Seal                                   // what a device does to an update before it leaves
// A page: rich body, title, properties and the bytes of blocks written by hand
fromFile, applyFile, fileText, edit, title, setTitle, setProperty, fileNote, pageFile, fileTextOf
setFolder(ydoc, without)               // the page is a folder without a note while its text is `without`
readDatabase, writeDatabase, stableJson // a collection's definition, a key per property and view
editorSchema, readEditorDoc, toMarkdownDoc, FIELD, META, PROPERTIES, SOURCES
// Where pages sit: the interface, and the folder a set of places projects to
Place, Placement { all(), set(id, change), subscribe(fn), ready?(), mayPlace?(id) }, project, paths
// Its implementation as a shared tree document
TREE, treePlacement(client), place, placesOf, folderOf

// @lydie/relay/browser
indexedDbStorage(name): SyncStorage

// @lydie/relay/testing
new TestRelay(compactAfter?, partBytes?)   // a relay in memory, for tests: transport(user) in process,
                                       // serve(port?) over WebSockets; setLevel(user, page, level),
                                       // cut(user, code?), restore(user), head, refusals,
                                       // lose(through), takeOut(doc, author)

// @lydie/relay/node
aesSeal(key): Seal                     // AES-256-GCM with one 32-byte key
```

## Tests

`bun run test` and `bun run typecheck` in this folder. The real editor over a relay, in two browsers,
is `apps/web/e2e/relay.e2e.ts`. What every storage has to do is `test/storage-scenarios.ts`: in memory in
`bun run test`, on IndexedDB in `apps/web/e2e/relay-storage.e2e.ts`. In `apps/web`, `bun run build:e2e` and then
`bun test --timeout 120000 ./e2e/relay.e2e.ts` (part of its `test:e2e`). `bun e2e/relay-typing.ts` there
prints the bytes and time per key.
