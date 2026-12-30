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
- A document's kind is in its id (`kinds.ts`): a bare id is a page, `threads:<page>` its comments, a
  log. A kind says which level it takes to write it. Page ids are `[A-Za-z0-9_-]`, 128 at most.
- `foldThreads` is a rule every device applies alike to stored records. A change to it changes what
  people see of threads that exist, so it needs a new record op, not another reading of an old one.
- Never take a refused edit back by hand: the client drops its copy and fetches the document.
- `protocol.ts` and the tags and deflate dictionary in `seal.ts` are the wire format. Stored updates
  use them too, so a change needs a new tag or message code, not a new meaning for an old one.
- A page's file text is a function of its document's state alone, so devices that hold the same
  state write the same bytes.
- Reading a document must not change it: y-tiptap deletes what the schema lacks, so `readEditorDoc`
  reads a copy.

## Public API

```ts
// @lydie/relay
new SyncClient({ seal?, note?, model? }) // connect(transport), disconnect(), doc(id) opens a page, close(id),
                                       // ids(), has(id), bytes(id), note(id), compact(ids), presence(id, state),
                                       // atomic(run): all of its changes are stored or none,
                                       // raise(id, model), tooOldFor(id),
                                       // append(logId, { op, target, payload }), records(logId), unsent(logId),
                                       // whenIdle(), idle, state, seen, openCount;
                                       // onRemote, onGone, onPresence, onTooOld, onSnapshotRefused, onStopped,
                                       // onRefused(refusals): what was lost, to keep as a conflict copy,
                                       // onReload(ids): the Y.Doc is dead, call doc(id) again
Refusal, Reason                        // "forbidden" | "too-old" | "fenced" | "invalid" | "atomic"
REMOTE                                 // the Yjs origin of updates that came from the relay
LEVELS, atLeast, kindOf, threadsOf, docsOf; Level, Kind
foldThreads(records): Thread[]; mayChange, redact; LogDraft, LogRecord, LogOp, Thread, Comment
webSocket(url, meter?): Transport; meter(frames?): Meter; Transport, Handlers, Link, Meter
encode, decodeClient, decodeRelay, Reader, Writer; ClientMessage, RelayMessage, Push, Item
squeeze, squeezeSnapshot, unsqueeze    // raw deflate with a preset dictionary, behind a one-byte tag
Seal                                   // what a device does to an update before it leaves
// A page: rich body, title, properties and the bytes of blocks written by hand
fromFile, applyFile, fileText, edit, title, setTitle, setProperty, fileNote, pageFile, fileTextOf
editorSchema, readEditorDoc, toMarkdownDoc, FIELD, META, PROPERTIES, SOURCES
// The workspace's tree and the folder it projects to
TREE, place, placesOf, paths, folderOf

// @lydie/relay/node
aesSeal(key): Seal                     // AES-256-GCM with one 32-byte key
```

## Tests

`bun run test` and `bun run typecheck` in this folder.
