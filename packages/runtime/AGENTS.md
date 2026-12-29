# AGENTS.md - @lydie/runtime

Runs the contract's operations in-process over ports (`Db`, `Search`, `Blob`, `Events`, `Clock`, `Ids`,
plus the acting `Actor`). Validates input and output with the contract schemas, checks scopes
(advisory locally; the core re-checks), runs each mutation (or transaction) in one `Db.write`
transaction, appends it to the upload queue and the history journal in that same transaction, records
how to undo it, and publishes its events after commit. Also: undo/redo stacks, link resolution, the
default body extractor, and the workspace layout model (`./layout`).

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`. `client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Depends on ports, never on concrete adapters. No SQL here; ports are domain-level.
- Handlers are pure logic over ports. One timestamp (`ctx.now`) per transaction.
- Handlers validate before they write (throw `LydieError` first), so a failed step of a session undo
  rolls back cleanly to its savepoint.
- Values the client decides (minted ids, sort keys) are recorded with `ctx.pin()` so the logged input
  replays to the same result on the server.
- Every mutation declared `undo: "inverse"` records, with `ctx.inverse(op, input)`, operations that
  restore exactly what it changed (the previous value, not a recomputation). `undo.test.ts` has one
  round-trip scenario per such operation and fails when one is missing.
- An undo takes back its own change or is refused (`src/undo-guard.ts`); it never replaces what was written
  since. The transaction notes each place that is written (`src/places.ts`: a title, a cell, one setting) and
  the journal what was left there. An undo is looked at where it writes: a place has to hold what was left, and
  one the change did not write is refused, so an operation needs nothing of its own for this. **A value** (a title, a place, a cell, a setting) must be the one the change left, whoever wrote the
  newer one: the same person in another window counts too. **Something made or trashed** has no value to
  compare, so whoever wrote there since counts, also where one has written over it oneself: the same person, in
  any window or session, is never someone else, nor is a later step of the same operation. Another person is.
  So is an agent, also one's own: its work is not
  thrown away unasked. So is what a folder brings in from another program.
  Not a write by anyone: a comment's anchor that follows its passage (`thread.setAnchor` keeps the author), a
  definition saved as it was, and the numbers a new ID property gives out, which the server may give otherwise
  (its clock and its rows are not the device's; no fingerprint may depend on either).
  A property that is taken away again (`columns`) has to hold what it held when it was made, usually nothing:
  one's own values have been undone by then. ID properties are left out, and so is a store without `column`.
  An entry without such notes, from an app before them, can only be undone with its session, and is refused
  when someone else was the last to write to a row it writes (`writtenByOthers`).
  A step with a name (`ExecuteOptions.step`) is undone out of its turn, so it may not be one that makes or
  restores something, it is never joined to another, and what was done since in what it takes away counts.
  An uploaded undo says that it is one (`undo` in its input), so the server sets off no automations for it.
  A host that only puts in order what was just written (a title its files cannot have, an empty text) passes
  `tidies: true`: the row keeps its author, and the undo still knows the value. A write by the system without
  it counts as someone else's.
- New port members are optional (`?`), with a fallback or an `internal` "not supported by this backend"
  error, so the core's Postgres ports keep compiling.
- Tests: `bun test` (`bun --filter=@lydie/runtime run test`).
- `conformance/` holds what every operation does as recordings any other store or core can replay, and
  the fuzzer (`conformance/README.md`). After a change to a handler that is meant, run
  `bun run conformance` and read the diff. A new operation needs an entry in `operations.ts`; a new
  refusal needs a step that meets it.

## A new host

What the core needs of the place it runs in, all of it. The iOS app is the example: `apps/ios/js` over
`Sources/LydieCore`. In this order, each with what says that it is right:

1. **The globals** (`host/globals.d.ts`): timers, `console`, `crypto`, `fetch`, `WebSocket`, text and base64
   coders, `URL`, `AbortController` and the like, each with the members the core uses. A bare engine has none
   of them, and may lack `Intl` (Hermes and QuickJS lack parts of it), which the core uses for the order of
   names and for numbers and days in English. The libraries ask for a little more: PowerSync and Yjs
   say `console.log`, `info` and `debug` too, and `lib0` keeps the `crypto` it finds as it loads, so the globals
   are there before the core is.
   _Right when_ `conformance/host` passes. `runHostSuite(globalThis, server)` answers what failed; `server` is
   the address that `bun conformance/host/server.ts` prints, and without it the network's cases are left out.
   Bun is the reference (`bun test conformance/host`), and that address is a page for a browser.
2. **The database**: SQLite with FTS5 and PowerSync's extension, as a `DBAdapter` of `@powersync/common`
   (`execute`, `executeBatch`, `executeRaw`, a write lock and read locks, `tablesUpdated` after a commit).
   `createStore` makes `Db`, `Search` and the version store of it, so a host writes no port of those.
   _Right when_ the 240 recordings of `conformance/recordings` replay (`replay`, `apps/ios/js/conformance.ts`).
3. **Files and secrets**: `Blob` (`put`, `get`, `delete`, `has`, `list`, by SHA-256), `NativeSecrets` for the
   session, and the folders for databases and photos.
4. **What `@lydie/host` asks for**, each a type there: `NativePush`, `SharedFolder`, a web sign-in and Apple's,
   the sync client's `AbstractRemote` over `fetch`. `packages/host/AGENTS.md` has what to call when the app
   starts, leaves, comes back and signs out.
5. **The screens**: `serveScreen` posts State, patches and Effects as JSON and takes Actions.
   _Right when_ the recordings in `packages/contract/generated/screens/recordings` replay on the real views.
6. **The editor**: Plume's engine in a context of its own. A page in the cloud needs `Replica`
   (`packages/sync/src/pages/relay.ts`), one on the device `openLocalText` (`@lydie/host/editor/local-text`).
   _Right when_ the recordings in `packages/plume-lydie/conformance` replay on the native view.

`Clock`, `Ids`, `Events`, `Versions` and `Exports` have defaults or come from the store and the server; a host
gives them only to change them. A host that is a page passes `pageLifecycle` and `xhrPut`
(`@lydie/sync/browser`); one that hears of the background itself calls `Collab.flush` and `Collab.wake`.

What the core assumes is held by the type checker: `tsconfig.portable.json` in each package of it checks the
source with ES2022, `host/globals.d.ts` and no platform's types, as part of `typecheck`. A new global, or a new
member of one, is added to that file with a case in `conformance/host`, and to every host. The files that may
name a platform are listed in `PORTABLE_CORE` (`scripts/check-boundaries.ts`).

### What the core costs a host

`apps/ios/js/core.ts` as the phone gets it, December 2026: 1,442 KB, 437 KB gzipped. By package: contract 321 (its screens
135, the texts of operations and schemas about 38), PowerSync 184, runtime 168, store 117, yaml 100, zod 96, Markdown's
parser about 180 with our package, Yjs 59, sync 53, host 41. Connectors, publishing and the hand-off are not in it. Such
a script has no second file to load later, so `await import` saves a host nothing: what it never runs has to be left out as
it is built, or be given to the core by the app.

## Kotlin host: what differs

On paper: Android is parked. Read in the engines' documentation, and in what Maven Central serves, in December
2026; **[unverified]** marks what neither says. Nothing here was run.

Android has no engine an app can call in its own process. `androidx.javascriptengine` runs V8 out of the
WebView in a process of its own, only where the WebView supports it, and its isolate gets data and gives answers
through the process boundary: every SQL row and timer would cross it. So a host brings an engine:

| Engine                                        | In the app, arm64 (compressed) | `Intl`                                                                       | Language                                                                                                                       |
| --------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| JavaScriptCore, `jsc-android-intl` 2026004    | 19.2 MB (6.7)                  | Yes, with ICU                                                                | iOS's own engine, so what runs there should run here [unverified]                                                              |
| JavaScriptCore, `jsc-android` 2026004         | 9.7 MB (3.4)                   | Its README promises right answers for en-US only, which is what we format in | As above                                                                                                                       |
| QuickJS (`quickjs-kt` 1.1.4), quickjs-ng      | 0.9 MB (0.4)                   | None; quickjs-ng calls it unlikely ever                                      | ES2023 and later, `BigInt`, `WeakRef`                                                                                          |
| Hermes 260318099, `hermes-android`            | 2.5 MB (1.1)                   | Off unless built with `HERMES_ENABLE_INTL`, then partial, over Android's ICU | `BigInt`, `WeakRef`, private fields. Off by default: async generators, a new `let` for each turn of a loop, temporal dead zone |
| V8, Javet 6.0.5 (`javet-v8-android`, `-i18n`) | 104.6 MB (24.9), 108.6 (26.2)  | Only `-i18n`, with a data file of its own to ship besides                    | All of it                                                                                                                      |

**The globals.** No engine alone has timers, `fetch`, `WebSocket`, `crypto`, `URL`, `AbortController` or streams.
Hermes documents `TextEncoder` and `TextDecoder`; assume nothing else. `apps/ios/js/globals.ts` makes them all from
some 25 calls (`apps/ios/js/host.ts`), with nothing of Apple's in it: a Kotlin host implements those calls,
runs that script first, then `conformance/host`. What to look at in Kotlin:

- `sha256`, `randomBytes`, the base64 and UTF-8 calls answer at once, so they are bound functions, not messages.
  Java's `String(bytes, UTF_8)` puts a mark for bytes that are no UTF-8: the strict call needs a `CharsetDecoder` that
  reports.
- `redirect: "error"` and a cut body are the HTTP client's: OkHttp follows redirects unless told not to.
- One thread owns the context. Timers, answers and socket events are posted to it, and microtasks have to be run
  after each: QuickJS leaves that to its host (`JS_ExecutePendingJob`), as Hermes does (`drainMicrotasks`).

**What the core needs of the language**: ES2022, `BigInt`, async generators (`export.ts`), look-behind and
`\p{…}` in regular expressions, `String.normalize`, and of `Intl` only `Collator("en", { numeric, sensitivity })`,
`toLocaleString("en-US")` and `toLocaleDateString`. `WeakRef` is not used; PowerSync uses `FinalizationRegistry`
for stream subscriptions, which we have none of.

- With QuickJS those three have to be made over `android.icu.text` (API 24) and put on `Intl`, `Number` and `Date`
  before the core loads: `contract/src/folder/names.ts` makes its `Collator` as it loads, and without `Intl` the core
  does not start. The `Intl` cases of `conformance/host` say when it is right.
- With Hermes the source must be compiled with its flags for async generators and block scoping
  (`-Xasync-generators`, `-Xes6-block-scoping`). Without the latter a closure made in a loop sees the
  last turn's `let`, with no error: run the 240 recordings before believing it. A host talks to it in C++ (JSI);
  `hermes-android` has no Kotlin API for this [unverified].

**Start-up.** The core is 1.4 MB of minified script. Hermes loads bytecode made at build time, which is its whole point.
`quickjs-kt` can keep modules as bytecode, not checked for a plain script [unverified]. JavaScriptCore and V8 parse
the source at each start; what that takes on a phone is [unverified] for all four. Measure it before choosing: load
`core.js` and open the store, on a slow phone.

**To begin with**: `jsc-android-intl`, since it is the engine the core is already proven on and has `Intl`; the cost is
6.7 MB of download. QuickJS is the one to measure against it, if size matters more than `Intl` by hand.

**The rest of the list** above is the same. SQLite: Android's own has no extension loading for an app [unverified], so
bundle one, as iOS does; PowerSync's extension has an Android build
[unverified for the version the store needs]. Push is FCM, whose address
`PushAddress` (`platform: "ios"`) has no form for yet; Apple's sign-in is a web page there.

## Public API

```ts
// src/index.ts
createRuntime<R = Operations>(config: {
  db: Db; search: Search; actor: Actor;
  scopes?: Scope[] | "*";            // default "*"
  blob?: Blob; events?: Events; clock?: Clock; ids?: Ids;
  versions?: VersionsPort;           // version history of bodies (see "Version history")
  registry?: R; handlers?: Handlers<R>;  // merged over coreHandlers; every op must have one
  extract?: Extract;                 // body analysis; pass @lydie/markdown's. Default: regex fallback
  extractLinks?: (md) => ExtractedLink[];   // deprecated, links only
  onEventError?, historyLimit? (200 steps per scope), coalesceMs? (1500)
}): Runtime<R>

runtime.ops.doc.move({ id, parentId, afterId? })    // typed, one function per operation id
runtime.execute(id, input, options?: ExecuteOptions)
  // ExecuteOptions: { actor?, scopes?, sessionId?, scope? (undo stack, default "default"),
  //                   history?: boolean (false: not on an undo stack),
  //                   activity?: boolean (false: nothing in the activity log), coalesce?: string, label?,
  //                   replay?: boolean (an uploaded log entry: trust its automation marks) }
runtime.as(actor, scopes?, { sessionId?, scope?, ... }?)  // e.g. an MCP session; own undo scope
runtime.transaction(label, async (ops) => { ... }, options?)  // one DB transaction, one undo step
runtime.history: {
  undo(scope?, step?), redo(scope?): Promise<boolean>;  // run inverses as ordinary operations; `step`: the one
                                                    // executed with that `step`, whatever was done since
  canUndo(scope?), canRedo(scope?), state(scope?): { canUndo, canRedo, undoLabel, redoLabel };
  subscribe(listener: (scope) => void); clear(scope?); record(step) /* internal */
}
// Errors are LydieError: invalid_input | not_found | conflict | forbidden | unknown_operation | internal
// undo/redo that no longer applies throws "conflict" and drops the step.

coreHandlers                         // handlers for every operation in the contract registry
// Activity log (src/activity.ts, see "Activity")
ACTIVITY_WINDOW_MS (10 min), ACTIVITY_KEYS_LIMIT (50), coalesceActivity(previous, draft, newId)
  → { kind: "insert", row } | { kind: "update", id, patch }, mergeActivityData(type, prev, next),
activityData(event, hint?), activityTarget(event), activityKeyOf(draft),
recordActivity(tx, event, hint, newId), activityDrafts(tx, [{ event, hint }]) (titles read in one
  round trip), writeActivity(tx, drafts, newId) (coalesces in order, batched through the port),
encodeActivityCursor, decodeActivityCursor
type ActivityHint { title?, keys?, quiet? }, ActivityDraft, ActivityDecision
addAttachment(runtime, blob, { workspaceId, documentId?, filename, contentType, data }, options?)
collectBlobs({ db, blob }, { graceMs? = 10 min, keys?, now? }) → { deleted, failed, referenced }
  // mark and sweep: purges never delete bytes (`attachment.purged`'s bytesRemoved = no row uses
  // them now); this deletes listed keys (Blob.list) no row uses, older than the grace period.
  // Excludes addAttachment on the same Blob object. scheduleBlobCollection(ports, { intervalMs?,
  // keys?: () => …, onResult?, onError? }) → { run, stop }: now and on an interval. Hosts: the
  // bridge (all staged/released keys), the web local backend (only keys it released)
createGettingStarted(ops /* doc + database */, { workspaceId, mode, mcpUrl?, today? }) → { id } | null
  // the contract's Getting started page through doc.create, database.*, doc.updateBody; null when
  // the page (derived id) already exists, live or trashed. Locally run it in
  // runtime.transaction(…, { history: false, activity: false }); the core runs it op by op
  // (LYD-313), each with activity: false
// template.install (handlers/template.ts, LYD-502): loads the bundle from
// `@lydie/contract/templates` on first use, then runs ordinary steps: doc.create / database.create
// for every page (parents first, no bodies; a collection keeps the title property and first view
// creating it made), database.setDefinition for every collection, then doc.updateBody. Every id
// in the template (pages, properties, options, views: `freshIds`) gets a new one and `remap`
// rewrites the strings that are those ids (relation values, view and filter references, a
// relation's collection). The top page gets a number when a sibling has its title
// (`uniqueTitle`); wiki links to the template's own pages are rewritten to the copy's path from
// its top page (`rewriteLinks`; by id where a title cannot be written in a path), so pages
// elsewhere with the same titles never take them. Markdown links are left as written.
sha256Hex(bytes)                     // attachment bytes are stored under their SHA-256
exportWorkspace({ read, blob? }, workspaceId, { attachmentsFolder?, onEntry?, rewriteLinks? }?)
  → AsyncGenerator<ExportEntry { path, data: string | Uint8Array, modified? }>
  // the workspace in the folder format (@lydie/contract planFolder): metadata in one read, then
  // one body or attachment at a time (each `read` may be its own transaction). The hosted core runs
  // it over its Postgres ports, so it exports exactly what the caller can read. `rewriteLinks`
  // (@lydie/markdown's, passed in: the runtime does not depend on it) turns links to files by id
  // (`attachment:<id>`, API URLs; the core passes it) into the files' paths in the folder, and
  // embeds of databases by id into their names (`planFolder`'s `databaseLink`).
  // `sections` (contract `FolderSections`) puts top-level documents in a folder per section (the
  // core: per teamspace unless there is one shared space, "Private", "Shared with you").
zipStream(entries) → ReadableStream<Uint8Array>   // fflate, one entry in memory; text deflated
exportFilename(name, now) → "Notes 2026-11-15.zip"
// workspace.export (handlers/workspace.ts): zips exportWorkspace over the query's transaction
// and hands it to the `exports?: Exports` port of createRuntime ({ save({ workspaceId, filename,
// data }) → { url, expiresAt }, workspaceName? /* when the workspace has no row here */,
// rewriteLinks? /* passed to exportWorkspace; the browser's port has it */ }): the
// zip is named after the workspace's row (`workspaces` port). A blob URL in the browser (apps/web), a save
// dialog on the desktop, the current directory in the CLI. Without the port it fails `internal`.
// `ExecuteOptions.onProgress({ done, total })` (`ctx.progress` in query handlers) hears how many
// of the export's entries are written.
resolveLink(tx, sourceDoc, { target, syntax })   // Obsidian rules, see below
resolveLinks(tx, sourceDoc, links)   // the same for many links: ids in one getMany, title keys in
                                     // one findAllByLinkKeys (each distinct key once)
touchesOf(op, input, inverse), touchesOverlap(a, b)   // conflict detection for session undo
placeKey(tx, workspaceId, parentId, { afterId?, beforeId?, sortKey? }, excludeId?)
bodyVersion, applyEdits, extract, extractLinks, linkKey, uuid, createUuidGenerator   // version 7 UUIDs, monotonic within a millisecond
type Extract = (markdown) => { links: ExtractedLink[]; blocks: ExtractedBlock[]; headings; tags; text }
type ExtractedLink = { kind, syntax, target, heading, blockId, sourceBlockId }
type Handler<O>, Handlers<R>, MutationContext, QueryContext, OpsProxy<R>, Runtime<R>, History, HistoryStep
type Prepare<O>, Prepares<R>, PrepareContext { versions, now, read(fn) }   // see "Version history"
// MutationContext: { tx, now, actor, actorRef, sessionId, operationId, groupId, search, blob, ids,
//   extract, emit(type, ws, data), pin(values), inverse(op, input), exec(op, input, { keep? })
//   (composite only; keep: undo leaves that step's change), afterCommit(fn), prepared?, ranRemotely?() }; emit takes an optional 4th `ActivityHint`
//   (see "Activity"); QueryContext has `prepared?` too

// Databases (src/database/, handlers/database.ts)
runView(rows, { config, database?, aggregates? }, window, ctx): ViewResult   // the reference view
  // engine (JS); `aggregates` adds `summaries` to the result and its groups
viewSummaries(config, properties) → { property, name }[]   // the summaries an engine computes
matchFilter, matchCondition, sortRank, groupKeys, groupRank, groupCmp, allGroupKeys, groupList,
countKey, bucketOf, cellValue, computeCells, rollupValue, formulaValue, rowScope, needsEvaluation,
resolveScalar, scalarsOf, dateKey, asciiLower, toViewRow; type ViewContext, RowDoc, PropertyLike, ViewSpec
// Rollups of formulas and rollups (LYD-487): the target is evaluated in the related collection
// (ViewContext.schemas, by database id), up to MAX_HOPS (3) relations away, with a cycle guard
// (ViewContext.depth/chain): past it, or on a cycle, the value is null and relations read empty.
rollupTarget(relation, targetId, ctx), isComputed(type), MAX_HOPS
// What every engine loads, hop by hop (database/related.ts): engines pass only "load these ids".
planRelated(properties, { targets, schemas }) → RelatedPlan   // relations each hop follows, from
//   the relations themselves, rollups and what formulas read (refsIn)
resolveSchemas(properties, targets, loadProperties) → DatabaseProperty[]  // ViewQuery.schemas
viewQueryOf({ database, properties }, { config, window, me, now, today, aggregates? }, { byId, ofDatabases })
  → ViewQuery   // a view's query with its rollup targets and schemas; database.query and liveView
loadRelated(rows, plan, load) → Map<id, RowDoc>   // one load (live docs among ids) per hop
queryRelated(q: ViewQuery, rows, load), queryContext(q, related): ViewContext, schemaMap(props)
// What SQL computes (LYD-486): rollupPlan(p, ctx) → RollupPlan | null (null: JavaScript only),
// canCompileCondition(plan, op), canCompileGroup(plan); needsEvaluation(spec, properties,
// { targets, schemas }) says per filter, sort and group whether a view must run in JavaScript.
evaluate(expr, scope), DateValue, LinkValue, FileValue, parseDate, addDuration, equals, compare,
truthy, isEmptyValue, toJson, toText, EvalError, MAX_LIST, MAX_TEXT, MAX_STEPS
                                              // Bases expression evaluator (formulas, raw filters)
pageFile(row, schema, ctx)                    // a page as Bases' file type (see "Formulas")
definitionOf(tx, id), queryView(ctx, def, config, window, today), requireDatabase(tx, id)
targetKey(target)                             // link target → title key; "X.base" → "x"
reconcileTwoWay({ forward, reverse }, rows, changed?) → Map<rowId, { key: ids | null }>
                                              // two-way pair agreement (see "Two-way relations")

// Ports (types): Versions, VersionsPort (+ restore?), RestoredVersion, BodyChange,
//   Db { read, write }, DbRead { docs, bodies, links, blocks?, attachments?,
//   history?, activity?, databases? }, DatabasesRead { get, list, properties, property, views, view, query? },
//   DatabasesWrite { insert, update, insertProperty, updateProperty, insertView, updateView },
//   DatabasePatch, PropertyPatch, ViewPatch, ViewQuery; docs.getMany / docs.updateMany (bulk)
// DbTx (+ writes, oplog, savepoint?). Optional capabilities: docs.slotKeys/withPropertyValue
// (doc.deletePropertyValue; without it the handler reads the tree), links.blockBacklinks/from/
// outgoing, activity.insertMany/updateMany, Blob.has, the bulk index writes. Plus LinkRow, BlockRow,
// HistoryRow, SlotAnchor, SlotKeys, AttachmentPatch, MentionsQuery. `workspaces?` (WorkspacesRead
// { get } / WorkspacesWrite { update(id, WorkspacePatch) }, WorkspaceRecord): the workspace's own
// row, which `workspace.rename` writes (role "owner" in its output: a workspace on a device is
// its person's; a slug only where the row has one; history touches `<workspaceId>|name|slug`)
// and `workspace.export` names its zip after.
// FreshOptions { fresh? }: bodies.put, links.replaceFrom and blocks.replaceFor get { fresh: true }
// from doc.create with an id it minted (no rows to replace; a backend may ignore it).
// docs.trashed(ws, { limit? }): newest deletion first; a backend may return more.

// "@lydie/runtime/memory"
createMemoryPorts(): { db, search, blob (+ size), events (published[], subscribe), state }

// "@lydie/runtime/layout" — pure, no DOM, no SQLite (runs in an Electron renderer)
reduceLayout(layout, action, newId): Layout     // structural sharing; no-ops return the same object
emptyLayout(newId), checkLayout(layout): string[], findTab, findGroup, activeGroup, groupsOf,
HISTORY_LIMIT (50 per tab), MIN_SIZE (0.05)
type LayoutAction = open (replace | tab | background; a replace of a document or page that
  another tab of the same pane shows activates that tab instead, moving it to the asked heading or
  block, merging asked-for `state` such as a collection's view, and closes the blank tab it came
  from) | close | closeOthers |
  closeAll { windowId? } (every unpinned tab of the window, in every pane; a lone Home: no-op) |
  activate | move | split |
  moveToSplit | resize | navigate | back | forward | leaveDocs | pin | setTabState | openWindow |
  closeWindow | focusWindow | focusGroup
// leaveDocs { ids, fallback?: { [id]: path }, windowId? }: trashed documents leave every tab's
// history; a tab showing one goes back, else to its fallback, else closes
// A window always has a tab: emptyLayout and openWindow without a path start with Home
// (HOME_PATH), and a window left without tabs gets a new Home tab (closing that one is a no-op).
// Home with no history is blank: navigating from it does not add it to the tab's back history.
// fillEmptyWindows(layout, newId): what parseLayout uses to give older saved empty windows Home
createLayoutController({ initial?, persist?, debounceMs? (300), newId? }) → { getState, dispatch,
  subscribe, subscribeTab(id), getTab(id), subscribeGroup(id), getGroup(id), flush, close }
openLayoutController({ persist: { load, save }, ... })   // restores (invalid → empty layout)
parseLayout(value): Layout | null
```

## Formulas (`database/evaluate.ts`, LYD-500)

- Formulas are Obsidian Bases expressions, written into `.base` files that Obsidian also
  evaluates: implement Bases' functions with Bases' names before anything of Lydie's own. Every
  function is listed in the contract's `FORMULA_FUNCTIONS` (the formula editor's reference);
  `formula-functions.test.ts` evaluates each entry's example, so add both together.
- They always run in JavaScript (the SQL engines compile rollups only; a view that filters,
  sorts or groups by a formula falls back to `runView`), so tests here cover every engine.
- An error (unknown function, wrong type) makes that cell null. Bounds per evaluation (a formula
  and the formulas it reads): lists of `MAX_LIST` (10,000) items, text of `MAX_TEXT` (100,000)
  characters, `MAX_STEPS` (200,000) evaluation steps; past them the cell is null.
- Values from linked pages: a relation reads as `LinkValue`s that carry their page
  (`link.file()`); `link.asFile()` / `file(link)` give a `FileValue` whose `properties` are the
  linked page's stored values, typed by its collection's schema (dates as dates, relations as
  links, one hop further). `note.Tasks.filter(!value.asFile().properties.Done)
.map(value.asFile().properties.Estimate).sum()` (or `.reduce(acc + value, 0)`).
- Loading (`related.ts`): a formula that reads a relation loads its pages (every relation is
  followed anyway). When it also opens pages (`asFile`, `linksTo`, `file(…)`), the planner asks
  for the related collection's schema (`resolveSchemas`) and follows that collection's
  relations whose key the formula names (`.Project`, `["Project"]`), one batched read per hop, up
  to `MAX_HOPS`. A page beyond the loaded hops reads as no page (null).
- Dates are UTC, as everywhere in the evaluator; `format()` takes Moment tokens (YYYY YY Q MMMM
  MMM MM M Do DD D dddd ddd dd d HH H hh h mm m ss s SSS A a X x, `[text]`), `relative()` reads
  like Moment's `fromNow()`.

Parity with Bases (help.obsidian.md/bases/functions, checked Nov 2026; added in LYD-500 marked +):

| Bases                                                                                                                             | Lydie                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Global: `if date now today duration number list min max link`                                                                     | yes                                                                                   |
| Global: `file()` +, `escapeHTML()` +                                                                                              | yes; `file("Name")` finds a loaded page by id or title                                |
| Global: `html image icon`                                                                                                         | no: cells show values, not rendered HTML, images or icons                             |
| Global: `random()`                                                                                                                | no: views would sort and filter differently on every read and page                    |
| Any: `isTruthy isType toString`                                                                                                   | yes (`isType("file")` +)                                                              |
| Date: `year … millisecond`, `date() time() format() isEmpty()`                                                                    | yes; `format` tokens +                                                                |
| Date: `relative()` +                                                                                                              | yes                                                                                   |
| String: `length contains containsAll containsAny startsWith endsWith isEmpty lower title trim repeat reverse slice split replace` | yes, with text patterns; `upper()` is Lydie's own                                     |
| String: regular expression patterns (`replace(/x/g, …)`, `split(/,/)`)                                                            | no: the parser has no regex literals (`/` is division)                                |
| Number: `abs ceil floor round toFixed isEmpty`                                                                                    | yes                                                                                   |
| List: `length contains* filter map reduce flat isEmpty join reverse slice sort unique`                                            | yes                                                                                   |
| List: `mean median stddev` + (Bases 1.10), `sum min max` + (Bases' summary expressions)                                           | yes, over the list's numbers                                                          |
| Link: `asFile()` +, `linksTo()` +                                                                                                 | yes; links are a page's relations                                                     |
| URL type                                                                                                                          | URLs are text                                                                         |
| File: `name basename properties tags ctime mtime ext`                                                                             | yes (`ext` is "md")                                                                   |
| File: `links` +, `asLink()` +, `hasLink()` +, `hasProperty()` +, `hasTag()` +                                                     | yes; links are relations, not body links (not loaded with views)                      |
| File: `path folder size embeds backlinks file`                                                                                    | null: a page has no path, folder or size in a view                                    |
| File: `inFolder()`                                                                                                                | not in formulas; a `.base` filter `file.inFolder(…)` is read as the collection itself |
| Object: `isEmpty keys values`                                                                                                     | yes                                                                                   |
| Regexp: `matches()`                                                                                                               | no (no regex literals)                                                                |
| `this`                                                                                                                            | no: there is no embedding page in a view's context                                    |

## Undo, history and sessions

- Every mutation's journal entry stores its inverse (`HistoryRow.inverse`, null when not undoable) and
  what it touched (`<id>|<aspect>`: title, position, body, properties.<key>, or `*` for existence).
- `runtime.history` keeps per-scope stacks in memory. A step is one operation or one transaction; a
  step containing a non-undoable change is not recorded. New changes clear redo. Undo of `doc.create`
  moves the document to the trash (so redo can restore it).
- `inbox.capture` (composite, LYD-385): finds the top-level page named `inbox` (case-insensitive) or
  creates it, then appends a list item (`captureLine`, `appendTo`) or, with a title, creates a page
  inside it (`url` → `Link`, `type` → `Type`, then `properties`). The first titled capture turns
  the inbox into a collection (`database.create` with its id, a list view, then
  `database.changeSchema` adding `INBOX_PROPERTIES`: Link, Type, Site, Captured); an inbox that was a
  collection and was turned back into a page (its database row has `deletedAt`) is left a page.
  An inbox collection whose Type select lacks the captured type (made before that type existed)
  gets the option (`database.addOption`), since `doc.create` adds none; it stays when the capture
  is undone (`exec`'s `keep`). `attachments` become
  `attachment.create` steps on the new page. Its steps run without their own scope check
  (`exec`): the composite's `inbox:write` authorises them.
- `doc.update` (composite, LYD-443; MCP `update_doc`): runs `doc.rename`, then the properties
  (`database.writeRows` for a row of a live database, so values are checked and named by id, key
  or name; `doc.setProperties` otherwise), then `doc.updateBody` last, because a hosted body write
  reaches collab before the transaction commits. Only the steps are logged. `version` is null when
  no body was given. Tests: `doc-update.test.ts` and its undo scenario.
- `history.undoSession` (composite) reverts a session newest first, each change in a savepoint; it
  skips changes that someone outside the session changed later (same entity and aspect, or `*`), those
  that depend on a skipped one, and those that fail. The result is one undo step for the caller.
- Agents run with `runtime.as(agent, scopes, { sessionId })`: their scope is `actor:<ActorRef>`, so
  their changes never land on the user's Cmd+Z stack; review and revert them by session.

### Editor text and the operation undo stack

Text editing keeps its own history (ProseMirror locally, Yjs `UndoManager` when collaborative). The
editor's Cmd+Z goes to that history while the editor has focus; elsewhere it goes to
`runtime.history.undo(windowOrTabScope)`. Body saves from the editor call `doc.updateBody` with
`{ history: false }`: they are journaled (so agent-session undo and audit still work) but never flood the
operation stack. Structural actions taken from the editor (rename via the title field, move, set
properties) are operations and do go on the stack; typing in a title should pass
`coalesce: "title:<id>"` so a burst is one step.

## Links and blocks

- `extract` returns links (kind, syntax, target, heading, block id, source block id), blocks that carry a
  `^id`, headings, tags and plain text. The regex fallback in `text.ts` is only a default; the real
  parser is `@lydie/markdown`'s, passed as `createRuntime({ extract })`.
- Resolution (`links.ts`, Obsidian's rules): an id (a UUID, or its older ULID spelling) → that document; otherwise the last path segment is a
  title matched case-insensitively (`.md` optional); with several matches prefer the source's own
  folder, then the shortest path, then tree order; a path ("A/B/Note") must match as a suffix;
  Markdown links starting with `./` or `../` resolve relative to the source. Folders are parent
  documents.
- Links are sticky: once resolved, a link keeps its target (by id) while that document is live, even
  after a rename, until its text changes. A save does not resolve a link written as before whose
  target is live (one `getMany` checks them), so a better match appearing later does not move it;
  relative Markdown links (`./`, `../`) always resolve again, since the source may have moved.
  Renames resolve dangling links that match the new title. The file bridge rewrites link text on
  rename, as Obsidian does.
- Links to trashed documents count as unresolved; purge unresolves them.
- Frontmatter links (`property-links.ts`): wikilinks and Markdown links in property values, and
  relation ids, are links with `sourceProperty` set. Body saves replace only body links
  (`sourceProperty` null) and property changes replace only property links (`indexLinks`,
  `relinkProperties` in `handlers/doc.ts`). Relinking reads nothing unless a changed property may hold a link.
  A row's relation keys are read once per database and transaction (`cachedRelationKeys`, keyed on
  the frame's own `tx` object; database and property writes, and purges, forget them).

## Notes

- Bodies are Markdown stored through the `bodies` port; `doc.get` returns `body: null` when no body is
  stored locally (for example a hosted document never opened on this device).
- `doc.updateBody` stamps `updatedAt`/`updatedBy` at most once a minute per author
  (`BODY_STAMP_MS`): a save by the author who stamped it less than a minute ago leaves the row
  alone (typing would rewrite it, and wake every live query on documents, per save). Another
  author stamps at once. `doc.restoreVersion` always stamps.
- Deleting is soft and cascades to live descendants; restore brings back what was deleted with it and
  moves the document to the top level if its parent is gone. Purge requires the trash and removes the
  subtree, its bodies, blocks, outgoing links and attachments; bytes are deleted after commit only when
  no attachment uses them any more.
- Search's typo fallback (LYD-389): `trigrams(text)` (pg_trgm-style, ASCII lower-case, words split on
  `TRIGRAM_SEPARATORS`), `queryTrigrams(query)` (first 64), `titleSimilarity(queryGrams, title)` and
  `SIMILAR_TITLE` (0.5), exported for @lydie/store's SQL. The memory search puts a title equal to the
  query first and, when nothing matches, returns titles with at least that share of the query's
  trigrams, scored `1 - share`, as @lydie/store does.

## Databases

- Handlers in `handlers/database.ts`. Schema and view operations write the `databases` port and record
  exact inverses. Row operations (`createRow`, `moveRow`, `duplicateRows`, `deleteRows`, `restoreRows`)
  are composite: they run `doc.*` and `database.setValues`, so the log holds only those (the core
  replays them without a database view engine).
- `database.setValues` is the one bulk write: checks values by type (`checkValue`), adds unknown select
  options (pinned as `newOptions`), keeps two-way relations consistent (see "Two-way relations"),
  writes all rows with `docs.updateMany`, and records one `setValues { exact: true }` inverse per
  database with the previous values. `exact` skips checks, options and relation syncing.
- Option renames/deletes, key changes and type conversions rewrite rows through the same path
  (`rewriteRows`), so each is one undo step that restores the exact previous values.
- `database.query` uses `databases.query` when the backend has it (SQL in @lydie/store) and otherwise
  `runView` over `docs.children` (memory ports, and the core until it implements the port).
- View semantics live in `database/view.ts` (top comment); @lydie/store's SQL must match them
  (`store/src/database.test.ts` runs 126 view cases on both).
- Link targets `X.base` resolve to the document titled X (inline databases, `![[Tasks.base#View]]`).

## Two-way relations (lydiehq/lydie#124)

A two-way pair is one set of links shown from both ends, as Obsidian derives backlinks from the
links in properties. Each end is stored (a row's frontmatter lists its own end, so Obsidian shows
it), and every way a value changes keeps the two ends equal:

- **A change on one end** (`syncTwoWay`, from `database.setValues` unless `exact`, and from
  `doc.setProperties` and `doc.create` on a row of a live database: `syncRowRelations`) reaches the
  other end as link adds and removes. A row also gets added where an end it names lacks it, so
  writing the same value repairs a pair that drifted apart. A `limit: "one"` end that gains a link
  loses its previous one, and that row loses the link back (a rewrite, LYD-246).
  `doc.setProperties` and `doc.create` record exact `setValues` inverses for the row's relation keys
  and the other rows, so undo restores both ends as they were, drifted or not.
- **Setting a pair up** (`adoptRelation`: `database.addProperty` of a relation, `updateProperty`
  making one two-way or naming an existing relation of the other database as its other side, which
  is then made to point back, `restoreProperty` of a two-way side, `setDefinition` adding or pairing
  a relation): values already under the key that are `[[links]]` naming a row of the related
  database by title become its id (frontmatter read before the property existed;
  `changePropertyType` to relation does the same before converting), then `reconcileTwoWay` makes
  each end the union of both. One rewrite of both databases' rows per side, with exact inverses,
  in the same undo step. Undo of a pairing re-pairs on redo, which reconciles again.
- **`reconcileTwoWay(pair, rows, changed?)`** (pure, `database/two-way.ts`) is the rule for many
  rows at once, also used by the file bridge when it indexes a folder. `changed`: rows whose values
  came from an edit made elsewhere, with their previous values. A link such a row dropped is dropped
  from the other end, unless that row changed too and still lists it; everything else is a union. A
  limit-one end keeps the link it holds (with none, the first implied one); the links it would
  exceed the limit with are removed from the other rows.
- Not touched: rows in the trash (as either end; they keep their values, as `doc.delete` leaves
  them), links to purged pages (dangling ids stay, as Obsidian keeps a link to a deleted note), ids
  outside the related database, a pair whose other side is deleted (one-way until restored).
- Tests: `database/two-way.test.ts`.

## Automations and buttons (`database/automations.ts`, LYD-501)

Not a mechanism of their own (plan §4, "One mechanism per job"): rules kept on a collection
(`config.automations`, a button property's `config.button`) that the runtime carries out as
operations. When a top-level operation has done its own work, the automations its changes set off
run their actions as further steps of it (`database.setValues`, `database.createRow`, through
`apply`): one transaction and undo step, the same actor and session, each step logged and
journaled. So they behave the same in the app, the desktop, the CLI, agents' MCP calls and on the
hosted core (which runs these handlers).

- Triggers: handlers report changes with `ctx.rowChanged(RowChange)`: `database.setValues` (not
  `exact`, not a schema rewrite), `doc.create` under a collection and `doc.move` into one (page
  added; its own values are not changes, so a duplicate or a page made from a template does not count as one; templates set nothing off). Undo/redo, the
  system actor (the file bridge reading a file edited in Obsidian) and edits outside operations set
  nothing off. `doc.setProperties` on a row (a page of a collection the caller cannot see) does not
  either.
- `offerToAutomations` (runtime.ts) decides at once which enabled automations a change sets off
  (`triggers`: page added, or the value changed and matches `to` via `matchCondition`) and queues
  them; `drainAutomations` runs the queue after the top-level operation (each automation once per
  page per operation), then what their steps set off. Loops: an automation never sets itself off
  again within one chain, and a chain stops `MAX_AUTOMATION_DEPTH` (3) automations deep; the
  automations it stopped are recorded, not thrown. An action's error fails the operation, prefixed
  `Automation "<name>":`. What an action names that is gone (a deleted property, a collection in
  the trash, a page no longer linked) is skipped.
- `{ now }` and `{ today }` are the transaction's timestamp in the device's local time; `{ me }` is
  the person (an agent's `onBehalfOf`). Resolved values go into the steps' inputs, so the log
  replays them exactly.
- Pinned into logged inputs under `AUTOMATION_KEY` ("automation", outside the input schemas):
  `{ by: { kind, id, name } }` on a step an automation or button took (the activity log labels
  those rows, `ActivityData.automation`; they never coalesce with the person's own), `{ ran: true }`
  on a step whose changes were offered to automations, `stopped` past the depth limit.
  `ExecuteOptions.replay` (the hosted core applying an upload) trusts these marks: an entry
  marked `ran` or `by` sets nothing off, because the steps the device's automations took are
  entries of the log too; without the mark (the device's collection had no automations) the core
  runs its own. Without `replay` the marks are ignored, so a caller cannot use them to skip
  automations. Ids an action mints are pinned by its steps as usual.
- `database.update { automations }` and a button's config are resolved by `resolveAutomations` /
  `resolveActions` (ids for names; values checked against types: a date for `now`/`today`, a
  number for `add`, a person for `me`, `checkValue` for literals; ids of deleted properties pass
  through, for undo).
- Renaming an option (`database.updateOption`) renames it in the collection's automations too
  (`renameAutomationValues`: triggers on that property, values its page actions set), in the same
  undo step. Buttons and actions on other collections' pages keep the old name (follow-up).
- It renames it in the collection's filter and in its views' filters and groups as well
  (`renameFilterValues`). Expressions, and filters of relations in other collections
  (`relation.filter`; editing those needs access there), keep the old name.
- A status option joins the end of its group (`optionIndex` in the contract: To-do for a value that
  was not an option), so sorting follows the order the groups are shown in.
- `database.pressButton` (composite) runs the button's actions with `ctx.runActions`, labelled
  `kind: "button"`.
- Views: a button has no value (`cellValue` null); a view that sorts, filters or groups by one runs
  in JavaScript (`needsEvaluation`), so the SQL engines never see it.
- Tests: `database/automations.test.ts` (each trigger and action, `to`, linked pages, addPage with
  linkBack, undo, loops and depth, disabled, agents, the system actor, buttons, determinism and a
  replay of the log with and without `replay`), undo scenarios for `database.pressButton` and
  `database.update`.

## Notes from LYD-169/170/171, LYD-200 and the store bug round

- Agent operations `database.writeRows`, `database.changeSchema` and `database.changeViews` bundle
  the fine-grained database operations, so an agent makes one call. Properties and views can be
  named by id, key or name. Each has an undo scenario test. `writeRows` also takes rows by unique id
  ("LYD-12") and a `markdown` body per row (`doc.updateBody` inside the same composite step), and
  returns each row's id, title and unique id.
- References (`database/refs.ts`): `resolver` (id, key or name; ambiguous names fail with the
  candidates), `resolveViewConfig` (filters, sorts, groups, columns, summaries, layout),
  `resolveFilterRefs`, `resolveWindow`, `resolveView`, `rowResolver`. `database.query`,
  `createView`, `updateView`, `update` and the agent operations use them; ids pass through, so
  stored configs and undo are unchanged. `updateView` and `update` pin the resolved input.
- `applyEdits(markdown, edits, { atomic? })`: replace, insertBefore, insertAfter, prepend, append.
  Atomic by default (the first edit that does not match throws `invalid_input` with its
  `editIndex`); `atomic: false` skips with warnings, for replaying uploads on the core.
- `doc.updateBody` inverses (`bodyInverse`): bodies of 1 KB or more get one contextual edit plus
  `expectedVersion` when that is smaller than half the body. If the body changed since, the undo is a
  conflict. Smaller bodies keep the whole body.
- `history.undoSession` counts a deleted document's live descendants as touched (`<id>|*`), so a
  child someone else added later blocks undoing the create.
- Queries search through `ctx.tx.search` when the port provides it. A search outside the read
  transaction hangs where reads share one connection (the browser).

- `doc.outgoingLinks` uses `links.outgoing` when the port has it. Otherwise it builds the result from
  `links.from` plus one `docs.get` per distinct target.
- `MutationContext.journal?(input)` gives the history journal a smaller, still valid input; the
  upload queue keeps the real one. The journal entry's input is `redactInput`ed (the contract's
  `secrets`: those values become `"[redacted]"`); the upload queue keeps them, since the server
  replays it, and the server redacts before it writes its own log. Test: `secrets.test.ts`. `doc.updateBody` with a whole large body journals the edit it
  amounts to, plus `expectedVersion` (LYD-244).

## What undo carries

Undo runs inverses as ordinary operations, which are uploaded: what one needs has to be in its input, where a
server that does not know the field leaves it out.

- `exact` (`database.update`, `updateProperty`, `changePropertyType`, `setValues`) and `restore`
  (`database.setDefinition`) put earlier settings back without checking or completing them, also on a
  collection that is a page again or in the trash (`anyDatabase`). A key in use is still refused.
- `linkTargets` (`doc.updateBody`, `doc.setProperties`, a row of `setValues.updates`): where links in the text
  that comes back lead, when a title no longer says so. `links` (`doc.rename`): which links the title
  lets go and catches. `backUnder` (`doc.delete`): the parent in the trash a restored page came from.
- `convert: false` on `changePropertyType` keeps every value, so nothing is numbered.

## Undo over someone else's change (`undo-guard.ts`)

An undo puts a value back only over the one its own change left. The first step of each journal inverse has
`left`: who made the change and a fingerprint of what each step will overwrite. `history.undo`/`redo` and
`history.undoSession` compare before they run it: where another value is there the step is refused
(`conflict`, "… was changed again since") and dropped. Making and trashing overwrite no value, so what counts is
whether someone else was the last to write there since. A step without `left` (an older journal) runs as before.

- An undone operation is logged with `undo: { found }` beside its own fields: a fingerprint of what it
  overwrote on the device. With `replay` (the hosted core) another value is a `conflict`. An older core ignores
  it, and an older app does not send it. Not for text, which documents merge.
- An inverse names only what changed (`database.update`, `updateView`), so that undo leaves the other settings.
- A new operation used as an inverse needs a case in `present` (it writes a value) or `TAKEN` (it takes away or
  brings back). The two-person fuzzer (`conformance/fuzz/interleave.ts`) finds one that is missing.
- What reads the version history cannot run in `runtime.transaction`: it is refused there at once.

## Links of relations (`relation-links.ts`)

A relation's value is a link while its property is a relation of the collection the page is in. A handler that
changes that calls `watchRelations` before and what it returns after; `doc.move` and `doc.restore` call
`relinkMoved`. The undo fuzzer checks after every step that the two agree. `links.fromMany` and
`links.danglingFrom` are optional ports: without the first a schema change reads the links of each row on its own,
without the second a rename's undo leaves the links it caught and `doc.restore` wakes none.

## Schema rewrites (LYD-246)

- Some database changes rewrite every row: option rename or delete, key change, type change, and the
  previous row of a limit-one relation reassign. They run through `databases.rewrite?(rewrite, fn)`
  (port; optional), so a backend that hides rows from the caller can include them. Local backends
  leave it out.
- The inverse steps of such a change carry `rewrite`. Undo and redo (`history.undo`/`redo` and
  `history.undoSession`) pass it on as `ctx.rewrite`, and `database.setValues` then runs inside the
  same rewrite, restoring hidden rows too.
- In a limit-one reassign, rows reached only through the reassign are written and journaled
  separately from the caller's own rows.
- The inverse of `database.changePropertyType` carries its `type` rewrite too. Run with that
  rewrite, the handler puts the given config back as it is, without `normaliseConfig`. A relation
  whose target database is gone (a folder whose ids did not match) can still be undone. Test:
  "undoes a type change of a relation whose target database is gone" in `undo.test.ts`.
- Tests: `database/rewrite.test.ts` wraps the memory ports as a backend that hides rows.

- Row templates: `runView`'s `ViewSpec.database.templateIds` and `ViewQuery.templateIds` leave them out.
  `database.listTemplates` lists them. `database.update` takes `defaultTemplateId` (one of `templateIds`;
  a page that leaves them stops being the default). Memory ports report `teamspaceId`/`privateOwnerId: null` on tree entries.

- Write path: operations whose input has `markdown` (1 KB or more) extract it before the write
  transaction (memoized, last 4), so a large body save holds the lock about 8 ms instead of about
  56 ms with the Markdown extractor. A save that leaves the links unchanged does not rewrite them
  (no wake-up for live link queries). Bulk port methods (`insertMany`, `putMany`, `replaceFromMany`,
  `resolveDanglingMany`, `replaceForMany`) are optional.

## Activity (`activity.ts`, LYD-304)

- `apply` writes every event an operation emits to the activity log, in the operation's
  transaction (so a failed transaction or savepoint leaves nothing). Titles are read right after
  the handler (`activityDrafts`); the rows of the whole transaction are written together before it
  commits (`writeActivity`: one `latestMany`, one `insertMany`, one `updateMany` where the port has
  them), coalescing in order exactly as one at a time. A savepoint that rolls back drops what its
  operations queued (the runtime wraps `tx.savepoint`). Handlers that know the target's title pass
  it (`writeBody`, `writeRows`), so a bulk change reads none. A composite's own `apply`
  records only events it emits itself; its steps record theirs, so nothing is counted twice.
  `history: false` operations and system actors (the file bridge) are recorded. Nothing is
  skipped by event type.
- Not recorded (LYD-410), events still published:
  - `ExecuteOptions.activity: false` (execute, `as`, `transaction`): nothing from that execution
    or transaction, composite steps included. Every `createGettingStarted` caller passes it: the
    web app and bridge-fs `openVault` on their transaction, the core on each operation
    (`executeOperation(…, { activity: false })`). Undo/redo of such a step would record (it is
    never on a stack: `history: false`).
  - Rows written by a schema rewrite (option rename/delete, key change, type change, unique id
    numbering, the previous row of a limit-one reassign, and their undo/redo through
    `ctx.rewrite`): `writeRows` and the key move emit `doc.propertiesChanged` with
    `ActivityHint.quiet` while `rewriting` is active (tracked per context whether or not the
    backend has `databases.rewrite`). The schema operation's own `database.changed` is the one
    row; a user's `database.setValues`, bulk or not, records each row.
  - Imports, uploads (handoff to the cloud) and the demo seeds record as usual.
- Coalescing (`coalesceActivity`, pure): the newest row with the same workspace, actor (ActorRef),
  session id, type, target and subject (`activitySubjectOf(data)`: `data.subject` kind and id,
  `data.teamspace` id) absorbs the change when its `lastAt` is less than `ACTIVITY_WINDOW_MS` ago:
  `count + 1`, `lastAt`, latest `targetTitle`, and data merged per type (rename: first
  `previousTitle`, latest `title`; move: first `previousParentId`, latest `parentId`; property
  changes: union of `keys`, capped at `ACTIVITY_KEYS_LIMIT`; workspace changes
  (`isWorkspaceActivityType`): latest, keeping the first `previousName`/`previousRole`/
  `previousLevel`/`previousVisibility`; others latest). The runtime itself only records events;
  a hosted workspace writes workspace changes (no target, a subject) with the same function.
- Titles: from the event, else read from `docs`/`attachments` after the handler. What the event
  cannot say comes from the handler as `ctx.emit(type, ws, data, hint)`: purges pass the title
  (the row is gone afterwards), property changes pass the changed `keys` (events carry the whole
  new properties).
- Port: `activity?: ActivityRead` on `DbRead`, `ActivityRead & ActivityWrite` on `DbTx`:
  `list(ActivityQuery)` (newest first by (lastAt, id), `after` = the previous page's last row,
  filters), `latest(ActivityKey)`, `insert(Activity)`, `update(id, ActivityPatch)`. Without it
  nothing is recorded and `activity.list` is `internal` "not supported by this backend". The
  handler asks for `limit + 1` rows to know whether there is a next page; the cursor is opaque
  (base64url of `[lastAt, id]`).
- `ActivityKey.targetId` is nullable (workspace changes); a port's `latest` need not know
  subjects, since `coalesceActivity` refuses a row about another subject.
- Tests: `activity.test.ts`, `activity-subject.test.ts`. Memory ports keep rows in
  `state.activity`.

## Version history (`ports.ts` `Versions`, `versions.ts`)

- `Versions { list, get, record?, checkpoint? }` is the port behind `doc.listVersions`,
  `doc.getVersion` and `doc.restoreVersion`. One provider per backend; the handlers never know
  which. Without the port those operations are "not supported by this backend".
  `createRuntime({ versions })` takes a `VersionsPort` (`Versions` plus an optional `restore`,
  kept apart so providers typed `Required<Versions>` need nothing new).
- The port is never called inside a database transaction (LYD-328): the three operations have
  a prepare step (`docPrepares` in `handlers/doc.ts`, `Prepare`/`PrepareContext`) that runs
  before the runtime opens its transaction, checks the document in its own read and calls the
  provider; the handler uses `ctx.prepared`. Snapshots kept in the same database (the browser's
  workspace, @lydie/store) would otherwise wait for the runtime's own transaction, which holds
  the browser's one connection, and a hosted provider would hold it over the network. Undo runs
  the prepare steps of a step's inverses before its transaction too. Inside
  `runtime.transaction` and composite steps (`history.undoSession`) the step runs in the open
  transaction instead. A prepare step belongs to the core handler: a backend that replaces the
  handler (the hosted core's `doc.restoreVersion`) does not get it. On the core, list and get
  now read the document, then call collab, outside a transaction.
- `VersionsPort.restore(documentId, versionId)` (a hosted workspace): the provider restores where
  the versions are kept and returns doc.restoreVersion's output (null: not found).
  doc.restoreVersion then writes no body, calls `ctx.ranRemotely()` (journaled, not queued for
  upload, which would restore twice), emits `doc.bodyUpdated` with the server's version and
  records `doc.restoreVersion { versionId: previousVersionId }` as its inverse, as the core does.
  Test: "restores through a provider that keeps versions elsewhere" in `versions.test.ts`.
- Every body write (`writeBody`: doc.create with a body, doc.updateBody, doc.restoreVersion) calls
  `record({ documentId, workspaceId, before, after, actor, at, restoredFrom? })` after commit.
- `doc.restoreVersion` is an ordinary body write: `checkpoint` first (so the body it replaces is a
  version, `previousVersionId`), then the write, with `doc.updateBody` as its inverse. The
  checkpoint is in the prepare step; a body that changed between it and the write gets
  `previousVersionId: null` (its `record` keeps the replaced body as `before_write`).
- `createSnapshotVersions(store: VersionStore, { windowMs?, keep?, days?, ids? })` is the provider
  for backends with no history of their own. A version is the body at the end of a round of edits
  by one author (10 minutes from its start); the newest version follows the body until the author
  changes or the window passes. A body that changed without a record is kept first as
  `before_write`. Pruned like the hosted core: the newest 50, plus the newest of each day for 30
  days (`pruneVersions`).
- `VersionStore { list, read, save }` is where snapshots are kept: `createMemoryVersionStore()`
  here, files in @lydie/bridge-fs, the `document_versions` table in @lydie/store (`store.versions`,
  browser workspaces). `createMemoryPorts()` returns `versions` (snapshots in memory).
- Tests: `versions.test.ts` (including "calls the provider outside the database's
  transactions"); the undo scenario for `doc.restoreVersion` in `undo.test.ts`.

## Favorites (`handlers/favorite.ts`)

- Port: `favorites?: FavoritesRead (& FavoritesWrite)` on `DbRead`/`DbTx`: `get(documentId)`,
  `list(workspaceId)` (id order), `insert`, `remove(documentId)`, `purgeFor(docIds)`. The acting
  person is the backend's business: a hosted one keeps them per user, a local one has one person.
- `favorite.add` pins its id and records `favorite.remove`; `favorite.remove` records
  `favorite.add` with the old id, so undo puts it back in its place. Purges remove them.
- Tests: `favorites.test.ts`, undo scenarios in `undo.test.ts`.

## Threads (`handlers/thread.ts`)

- Ports: `threads?: ThreadsRead (& ThreadsWrite)` on `DbRead`/`DbTx`: `get`, `list(documentId,
{ includeDeleted? })` (threads and replies, oldest first), `insert`, `update`, `purgeFor(docIds)`.
  One `ThreadRow` per thread and per reply (`parentId`); `assembleThreads(rows)` builds `Thread[]`
  and leaves deleted replies out. `openThreads(tx, documentId)` is for `doc.get`.
- `thread.create` with a quote finds it in `ctx.extract(body).text` (as given, then as plain text
  if it was Markdown), stores `describeQuote`'s anchor and pins it with `exact: true`. A quote
  that is not there is `invalid_input`; nothing is written.
- Only the author edits (`sameAuthor`). Deleting someone else's thread is the backend's call (the
  core needs edit access).
- Threads stay when their document goes to the trash and are removed by `purgeDocuments`.
- Thread events are activity on the document (`activityTarget`).
- Undo: every mutation is `"inverse"`; aspects `body`, `anchor`, `resolved` (`history.ts`).
- Edit threads (`kind: "edit"`) are left over from earlier versions, which marked what an agent
  wrote. Nothing records them any more; `openThreads` and `thread.list` leave them out.
