# The core without React Native

A proof, not an app: the shared TypeScript core (operations, store, sync, collaboration) in a bare
JavaScriptCore context, on a thread of its own, under a SwiftUI list. No package of the core was changed.

```sh
xcrun simctl boot <udid>
SIMULATOR=<udid> ./build.sh                     # the list of pages (-create makes three first)
SIMULATOR=<udid> ./build.sh -selftest           # measures and checks, prints JSON
SIMULATOR=<udid> ./build.sh -selftest -skiplocal -hosted "Core proof"   # against a local server on port 4100
```

It takes what is in the install already: op-sqlite's SQLite source, PowerSync's Rust extension from the phone
app's pods, and the phone app's built editor (`bun run build:plume`). There is no `package.json`: the
workspace does not know this folder. Types: `bun check --no-script` here.

- `js/host.ts`: everything Swift gives the core, typed. `js/globals.ts` makes the web's globals of it, in a
  script of its own that is evaluated first: some libraries read `crypto` as they load, and neither a
  bundler nor a formatter keeps an import first.
- `js/database.ts`: PowerSync's database over the host's SQLite, as its React Native package is over
  op-sqlite. `js/entry.ts`: what the app may ask.
- `Sources/CoreHost`: the context, its thread, SQLite, the network. `Sources/Proof`: the screen and the test.

## What a bare context lacks

It has `console`, `Intl`, `WeakRef` and `WebAssembly`. Supplied: `setTimeout`, `setInterval` and their
`clear`s, `queueMicrotask`, `performance`, `atob`, `btoa`, `TextEncoder`, `TextDecoder`, `crypto`
(`getRandomValues`, `randomUUID`, SHA-256), `structuredClone`, `AbortController`, `AbortSignal` (with `any`
and `timeout`), `URL`, `URLSearchParams`, `Headers`, `fetch` with a streamed body, `WebSocket`. Not
supplied: `ReadableStream` (only a workspace's export uses it).

The store is not made on the runtime's `Db` port but on a PowerSync database, in local workspaces too: its
schema is applied by PowerSync's extension. So the seam is one lower than the port, a `DBAdapter`, and the
extension is needed everywhere.

## Rules for threads

1. The core has one thread, with a run loop and a stack of 8 MB. Not a dispatch queue: the collector's timers
   belong to the run loop of the thread that made the context, and a queue's stack is 512 KB.
2. Nothing blocks for the core, and the core blocks for nothing: calls are `async`, SQLite has a queue for
   each connection, the network its own.
3. The app decodes what the core says off the main thread, and gives the main thread values.
4. The editor's engine is another context, on the main thread. The two share nothing but messages.
5. The core works in pieces. What holds its thread holds every tap that needs an answer, however free the
   main thread is: a piece of 500 ms made a call wait 530 ms. Long loops await between pieces.
6. A core ends when it is told to (`stop`), on its own thread; from then on it refuses calls. Letting go of
   one with a timer still to come ends the app.
7. An answer and the snapshot it causes come in no promised order. A screen is made of snapshots only.

## Measured

iPhone 17 simulator, iOS 27.2, on a Mac that was busy with other builds, JavaScript compilation off as on
a phone (a loop that takes 32 ms compiled took 300). A phone will differ.

|                                                                     |                                                 |
| ------------------------------------------------------------------- | ----------------------------------------------- |
| Script evaluated and first call answered                            | 99–131 ms                                       |
| Start to first query, 5,000 notes and 2,000 rows                    | 127–130 ms, of which opening the database 31–35 |
| Start to first query, new database                                  | 188–199 ms                                      |
| Memory: before, with core and database, after importing 7,000 pages | 29, 42, 116–128 MB                              |
| A call and its answer, from the main thread                         | 0.026–0.029 ms, p95 0.030–0.035                 |
| First level of the workspace                                        | 0.6 ms, p95 1.3–2.1                             |
| 2,000 rows of a view, in two windows                                | 93–103 ms                                       |
| First 60 rows of it                                                 | 8–11 ms                                         |
| 1,000 pages, one operation each / in one transaction                | 2.4–2.9 s / 0.5–0.7 s                           |
| First sync of 5,741 documents                                       | 1.2–1.6 s                                       |
| Upload of 3,000 pages, one operation after another                  | 99 s                                            |

While it works, 120 frames a second on the main thread, a letter typed six times a second, and a tap that
asks the core for the first level twenty times a second:

|                                           | Worst gap  | Frames over 16.7 ms | Worst keystroke | Worst tap |
| ----------------------------------------- | ---------- | ------------------- | --------------- | --------- |
| Nothing                                   | 8.4–8.8 ms | 0                   | 3 ms            |           |
| Importing 7,000 pages, 17–23 s            | 13–20 ms   | 0–2                 | 12–19 ms        | 23–48 ms  |
| The same with the core on the main thread | 30–78 ms   | 25–76               | 11–28 ms        |           |
| First sync of 5,741 documents             | 8–17 ms    | 0                   | 2–16 ms         | 2–19 ms   |

## PowerSync

**What runs here** is PowerSync's JavaScript SDK over a `DBAdapter` in Swift. `@lydie/sync` is used whole:
session, operation queue, connector, collaboration. `BasePowerSyncDatabase`, `AbstractRemote` and
`AbstractStreamingSyncImplementation` come from `@powersync/shared-internals`, which PowerSync's own packages
extend but which promises nothing to others: pin it, and expect work at upgrades.

**The Swift SDK** (1.17.3, read and not run) is Swift alone since 1.14.0, with the same Rust extension. It
could own the connection to the service:

- `OpenedPowerSyncDatabase(schema:pool:identifier:logger:)` takes a pool of ours,
  `SQLiteConnectionPoolProtocol` (`read`, `write`, `withAllConnections`, `tableUpdates`, `close`). The pool
  must be ours: the callbacks of `writeLock` and `writeTransaction` are synchronous, and the runtime awaits
  between the statements of a transaction. Its changelog calls implementing the pool internal.
- `connect(connector:options:)` with a `PowerSyncBackendConnectorProtocol`: `fetchCredentials()` and
  `uploadData(database:)` ask the core, which drains its operation queue; then `getCrudBatch(limit:)` and
  `complete()`, in the order `connector.ts` has.
- `currentStatus` in place of the JavaScript status.

It would replace `db.connect` and the stream in JavaScript. The session, the operation queue, the workspace's
life and the collaboration pool stay. The store would still need its adapter.

**Kotlin** (1.16.3, read and not run): the same, with less in the way. `writeLockAsync` and
`writeTransactionAsync` take suspending callbacks, and `PowerSyncDatabase.opened(pool, scope, schema,
identifier, logger)` a pool of ours. What this proof does would be done there with a JavaScript engine the
app brings (Android has none to embed in the system), a SQLite that loads extensions, and
`libpowersync_aarch64.android.so`.
