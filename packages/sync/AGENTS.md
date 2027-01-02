# AGENTS.md - @lydie/sync

Cloud sync peer: session and window scope, PowerSync connector that uploads the runtime's operation
log to `/v1/sync/upload`, Hocuspocus collab pool with offline Yjs persistence, attachment upload
queue, the local → hosted hand-off, one status model, and a composition helper for the apps.
Wiring for web and desktop: `INTEGRATION.md`.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract` (pure helpers such as `gettingStartedId`), `@lydie/store`, `@lydie/sdk`.
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.
Runtime and platform types are restated structurally in `src/types.ts`; the runtime is built by the
app and injected (`createRuntime` option). Tests use the real one (`test/store.ts`, `simulation/`).

## Rules

- Optional peer: the app must work without it (local mode).
- No SQL: talk to the database through `@lydie/store` (oplog, uploads, ports). Yjs persistence is a
  port (`YjsPersistence`): the store's `yjs` tables, IndexedDB (the desktop renderer), memory in tests.
- The upload source is the operation log, never PowerSync's row CRUD queue. CRUD entries are only
  completed, and only after the log was seen empty (see `connector.ts`).
- Never swap a database under a window: a scope is chosen once at startup (`WindowScope`).
- Tests: `bun test` (unit, fake core in `test/fake-core.ts`, in-process Hocuspocus in
  `test/collab-server.ts`). Live: `bun run test:live` against a running hosted core (self-contained,
  skips with a message when the stack is down). Do not use `expect(promise).rejects` on store
  promises (see store/AGENTS.md).
- `simulation/` plays whole workspaces under one simulated clock, with disks that fill up, apps that are killed
  and messages out of order, and checks named facts (`simulation/README.md`). `bun run test` plays every plan
  that ever went wrong; `bun run simulate` looks for new ones. A sync bug starts as a plan there.

## Public API

```ts
// Session and scope
createSession({ baseUrl, secrets, fetch?, version?, client?, checkTimeoutMs?, revokeLater? }): Session
  // revokeLater: a sign-out that did not reach the server is made up for at the next load or sign-in;
  // the token stays in `secrets` until then, so only where that is a real secret store (the phone)
  // client: "desktop/<version>" or "web/<version>", sent as `Lydie-Client` on every request. The
  // core answers a build below its floor with 426 `client_outdated` (CLIENT_OUTDATED in
  // @lydie/contract); session.outdated (Observable<boolean>) is true from that answer until any
  // request succeeds. The sync engine then keeps every queued change and reports `outdated`.
  // signIn rejects with an ApiError coded TWO_FACTOR_REQUIRED when the account has two-step
  // verification; verifySignIn({ code, method: "app" | "backup" }) finishes it (the challenge from the
  // `lydie-two-factor` header, ten minutes). twoFactor.{ hasPassword(), enable(password) → { uri,
  // backupCodes }, confirm(code), disable(password), backupCodes(password) }: confirm and disable
  // take over the session the server replaced them with. setImage(image | null) sets the picture
  // (Better Auth's update-user; the core copies it to the person's memberships) and refreshes the
  // stored user. requestPasswordReset(email) answers alike for any address; resetPassword({ token,
  // newPassword }) needs no session, ends every session of the account and does not sign in
  // (INVALID_TOKEN when used or expired); changePassword({ currentPassword, newPassword,
  // signOutOthers? }) (INVALID_PASSWORD), and with signOutOthers takes over the new session the
  // server makes. Fakes: test/fake-core.ts (`passwords`, `resetMails`); src/password.test.ts.
  // Every stored session change is ordered with the state; one that finishes after a sign-out or
  // another sign-in (setImage, two-step changes) changes nothing and rejects.
  // createPkce() → { verifier, challenge }: with a challenge in socialUrl the core exchanges the
  // one-time token only with its verifier (the phone; the web and desktop apps send neither).
  // sameUserAs: signing in again to confirm; another account's session is ended (DIFFERENT_ACCOUNT).
  // createNonce() → { raw, hashed }: for signInWithApple, Apple gets `hashed`, the core `raw`.
  // load(): the stored token and user, no network (windows open from it; a token this session saw
  // refused stays "expired"); check(): the server's
  // answer (fresh details, or expired) within checkTimeoutMs (CHECK_TIMEOUT_MS, 10 s; offline or
  // slow keeps the session); restore() = load, then check.
  // { state: Observable<SessionState>, api: ApiClient, token(), user(), load(), check(), restore(), signIn({email,password}),
  //   signUp({email,password,name?}), socialUrl(provider, returnTo, challenge?),
  //   signInWithToken(oneTimeToken, { verifier?, sameUserAs? }), signInWithApple(identity, { sameUserAs? }), signInMethods(),
  //   signOut(), deleteAccount({password?,code?,appleAuthorizationCode?}) /* rejects coded with the reason */, markExpired(), workspaces(), createWorkspace({name,id?,gettingStarted?}),
  //   teamspaces(workspaceId) }
  // workspaces(): callers at the same time share one request (per token; nothing is kept after it).
readProviderReturn(url) → { token } | { error } | null; withoutProviderReturn(url)   // ?login= / ?login_error=
SessionState = signed-out | signed-in { user, token } | expired { user }
WindowScope = { kind: "local", workspaceId | null } | { kind: "hosted", workspaceId }
formatScope, parseScope, hostedDatabaseName(userId), createScopePreference(kv).{ get, set, choose }
createSignedOutUsers(kv).{ list, deleted, add(userId, { deleted? }), remove }   // accounts signed out
  // here whose copy is still to go; a deleted account's copy goes even with unsynced changes
forgetSignedOutUsers({ kv, currentUserId, unsynced(userId), remove(userId) }) → { removed, kept }
  // run at start (web, desktop renderer for its IndexedDB bodies, desktop main for the database)
  // and whenever no window has a copy open; a copy with unsynced changes is kept, not discarded
hasUnsyncedChanges(store, bodies?)   // operation log, changes the server refused and nobody
  // dismissed, attachment uploads, dirty Yjs bodies

// Composition
createHostedBackendParts({ scope, baseUrl, version, secrets, openStore, createRuntime, blob?,
  yjs?: (user, store) => YjsPersistence /* e.g. store.yjs */, session?, fetch?, put?,
  WebSocketPolyfill? }): Promise<HostedParts<R>>   // collab is gated with whenServerHas
  // createRuntime({ store, actor, user, versions }): pass `versions` to @lydie/runtime's
  // createRuntime; it is createHostedVersions(session.api)
createHostedVersions(api, { timeoutMs? (15 s) }): HostedVersions { list, get, restore }
  // the runtime's `VersionsPort` in a synced window: GET /v1/documents/{id}/versions[/{v}],
  // POST …/{v}/restore. The server keeps the versions; a restore is merged into the live
  // document there (collab) and the runtime writes no body and queues no upload for it. get and
  // restore answer null on 404; no connection or no answer in time is a LydieError("internal",
  // VERSIONS_OFFLINE), a 401 "forbidden" (sign in again), other errors keep the server's code
  // and message. Tests: src/versions.test.ts against the fake core (its `bodies`, `versions`,
  // `addVersion`: list, get and a restore that keeps the replaced body as before_write)
whenServerHas(store, docId, signal)   // resolves once the page's access row has synced down
  // { user, session, store, runtime, sync, collab, search, images, status, backendStatus, needsReopen, start(), close() }
createImageProxy(api, workspaceId): ImageProxy   // parts.images: url → the core's image-proxy URL
  // (POST /v1/workspaces/{id}/images/proxy-urls, the images asked for in one tick together,
  // kept 6 h); the apps pass it to createLocalBackend's `resolveRemoteImage`
createHostedSearch(api, { timeoutMs? (8 s) }): HostedSearch   // parts.search: GET
  // /v1/workspaces/{id}/search; a device has every title but only the bodies it opened, so the
  // apps pass it to createLocalBackend's `remoteSearch`
  // throws SignInRequiredError when signed out

// Sync engine
createHostedSync({ store, api, session, outdated?, blob?, put?, backoff?, powersync? }): HostedSync
  // powersync: { retryDelayMs?, crudUploadThrottleMs?, connectTimeoutMs? (30 s) } | false
  // start() starts uploading before PowerSync connects (uploads go to the API). A connect that
  // has not returned after connectTimeoutMs means PowerSync's workers are stuck (it does not
  // wait for the network): the status is "error" with STALLED_MESSAGE and `stalled: true`
  // unless PowerSync syncs anyway, so the window shows what it has instead of "offline" and
  // skeletons for good, and the web app can offer to reload its tabs.
  // download.ts: PowerSync keeps a token past its end. One that is refused, or that ended with the
  // stream, is renewed at once by connecting anew. The status says "connecting" until a second try
  // in a row fails; also a fresh token refused is "auth-expired".
  // An upload error PowerSync keeps after a later sync completed (a write checkpoint it asked for
  // again) is not one: storeStatus() in sync.ts.
  // PowerSync reports a connection it could not make as an error, offline or not. While it
  // does, the engine asks the core's `/health` (10 s at most, again with backoff and on
  // flush()): no answer is "offline", any answer is "error" with PowerSync's message, and
  // until the first answer the state is "connecting".
  // { connector, attachments, status: Observable<SyncStatus>, rejected, warnings, dismissRejected(ids?),
  //   start(), stop(), flush() }
  // stop() ends a run: nothing it started connects, uploads or reports after it; start() while
  // stopping waits for the stop. flush() rejects once stopped (the session may be another
  // account's by then) and when not signed in.
  // rejected changes are saved in store.meta ("sync_rejected") and come back after a restart
  // until dismissed (LYD-188)
SyncStatus { state: signed-out|auth-expired|offline|connecting|syncing|synced|error,
  reason: SyncReason | null /* why "error"; "token-refused" goes with "auth-expired" */, pendingOperations,
  pendingUploads, uploading, conflicts, rejected, lastSyncedAt, error, retryAt, stalled,
  outdated /* the core refuses this build: "error" with OUTDATED_MESSAGE, nothing is dropped */,
  awaitingFirstSync /* signed in, not "error", and no full sync since the engine was created
    (PowerSync's lastSyncedAt is older): the window's data may not be here yet */ }
toBackendStatus(status) -> plugin-api BackendStatus shape; deriveStatus(facts)
withPageText(status, collab.hasUnsentText, toSyncing)   // "syncing" for "synced" while an open page has
  // text the server lacks. The hosted parts' `status`, `sync.status` and `backendStatus` say so already;
  // the desktop's renderer adds it to what main sends (`sayUnsentText`, apps/web/src/desktop.ts)
createConnector({ api, uploader, oplog, mutex? }) -> PowerSyncBackendConnector & { drain() }
createUploader({ api, oplog, batchSize? (≤500), batchBytes? (MAX_BATCH_BYTES, 4 MB of entry JSON;
  a larger entry goes alone), onRejected?, onWarnings?, onResults?, retries?, backoff? })
  .{ send(entries), drain() }; settle(entries, results), bySize(entries, maxBytes)
OplogPort { list({ limit? }), remove(ids), isEmpty?() }   // isEmpty: the connector's check
  // between CRUD batches without reading an entry (falls back to list({ limit: 1 }))
RejectedChange { operationId, operation, input, workspaceId, createdAt, reason, rejectedAt,
  pageTitle? /* before the change; null: the page is gone */ }

// Collab
createCollab({ api | token, persistence, url?, user?, reconnect?, compactEvery?, flushMs? (500),
  idleDisconnectMs?, gate?: (docId, signal) => Promise<void>, signedIn?: Observable<boolean>,
  WebSocketPolyfill? }): Collab
  // signedIn: a refused session stops the token retries ("auth-expired") until it is true again,
  // then every document reconnects (createHostedBackendParts passes the session's); without it a refused
  // token is retried with backoff and the next one that comes ends "auth-expired". The pool's
  // connection is "idle" with nothing open (after the idle disconnect); close() is idempotent
  // updates are stored merged (Y.mergeUpdates), one append per document at most every flushMs,
  // and at once when the document is released, before whenSynced resolves, on close, and when
  // `lifecycle` says the page is hidden or goes; compactEvery counts those appends
  // after a write that failed the next one stores the whole state, since later updates cannot be read
  // without it; a document opened again as it closes is read once its last write is done
  // gate: a document is edited and persisted locally at once and connects only after its gate
  // (the server has it); so pages created offline or a moment ago are never refused or lost
  // providers use Hocuspocus' sessionAwareness (each one its own session on the server), so a
  // document closed and opened again at once never reaches the closing connection
  // { open(docId): CollabDocument, warm(docId, holdMs?), status, hasUnsentText, setUser(user), pushPending(timeoutMs?),
  //   forgetUnreadable(readable), discard(docId), flush(), wake(), close() }
  // flush: stores what waits in memory now, for an app without a `lifecycle` (the phone, going
  // to the background). wake: reconnects at once after the app was suspended, also over a socket
  // that still looks connected.
forgetUnreadableWhenSynced(collab, synced, readable)   // each time sync catches up, drops the stored
  // bodies of documents the user can no longer read (not open, no unsent edits); hosted parts do it
  // A document whose last write fails as it closes stays until the write succeeds or it is opened
  // again (the new one takes the text over); close() waits up to 5 s for that. onLeftUnsent(listener)
  // tells of a document closed with changes the server has not taken.
pushPendingWhenSynced(collab, synced)   // sends those as they close and each time sync catches up
  // warm: opens a document ahead of its being asked for and holds it `holdMs` (10 s), so an
  // `open` then finds it loaded. Returns nothing when its body is here (a copy stored on this
  // device, or the server's has arrived), else a promise for when it is; a document the server
  // lacks (gated) does not resolve it, so callers bound the wait. Hover prefetch and the apps'
  // background fetch of likely pages (`apps/web/src/warm-bodies.ts`) use it.
CollabDocument { id, ydoc, awareness, state: Observable<CollabDocState>, loaded, hasBody(), body,
  whenSynced(ms?), release() }   // hasBody false: `ydoc` is empty because nothing has arrived
CollabDocState { status: loading|offline|connecting|syncing|synced|unavailable|auth-expired, readOnly,
  level, unsyncedChanges, reason, lastSyncedAt, keptUnsent, unsent }
  // unsent: changes here that the server has not taken, also from before a restart
  // keptUnsent: access ended (or the page was deleted) with changes here that the server never
  // took. The stored copy then stays, dirty, instead of being cleared; `Collab.discard(docId)`
  // forgets it. Until then it is tried again at each start and counts as unsynced
  // a local copy that cannot be read is "offline", readOnly, with the error as reason, and never
  // connects (`loaded` rejects); opening it again after the last release tries again
YjsPersistence { load, append, replace, clear, setDirty, dirty }
createMemoryYjsPersistence()
// `@lydie/sync/browser`, for a page: createIndexedDbYjsPersistence(name), indexedDbYjsDirty(name),
//   deleteIndexedDbYjsPersistence(name), xhrPut (`put`, with progress), pageLifecycle (`lifecycle`).
//   A page that gives no `lifecycle` loses the last half second of typing with its tab.

// Page text on a device whose editor is a native view (`@lydie/sync/pages`, src/pages/)
openHostedBody({ documentId, collab, store, user }): HostedBody   // status, attach(replica), flush, close.
  // No view is attached before the text has arrived: an empty one would write over it (body.test.ts)
createRelay(options): Relay   // the document here ⇄ the replica in the view (`Replica`), as base64 updates
createPrefetch, createTextIndex, plainText, markOpen, listenToMarks

// Attachments
createAttachmentSync({ api, store, blob, put?, fetch? }).{ progress, run(), downloadUrl(id), download(id) }
  // run() → { uploaded, waiting, failed, rejected }: bytes the server refuses, or storage does three
  // times, or of a page it never got once nothing is left to send, are "rejected" (not pending, not
  // retried). A file that fails does not keep the others: they are sent, then the failure is thrown.
  // onRefused, onUploaded: the engine puts a refused file among `rejected` (operation
  // "attachment.upload", its id as operationId, the file's name in the reason) until it is sent

// Hand-off
planHandoff(source { store, workspaceId, blob? }, target { api, userId, workspaceId, teamspaceId, version },
  { bodies? }): HandoffPlan (summary: counts incl. databases, existingInTarget, conflicts, missingBytes,
  warnings)
runHandoff(plan, { bodies?: { toYjs, collab? }, storage?, put?, onProgress?, signal? }): HandoffResult
  // Order: documents (rows without their relation values), databases (database.create on the
  // document with the source's title property and first view, database.setDefinition with every
  // live property, option, view and setting, then relation values as database.setValues
  // { exact } so the core indexes them as links; LYD-342), bodies, attachments, trash (doc.delete,
  // database.delete for databases turned back into pages, attachment.delete). Database steps report
  // progress as "documents" but have their own checkpoint. Trashed properties and views go in
  // database.setDefinition rounds (with the title; one per slot a key deleted twice needs) just
  // before the live definition, which moves them to the trash, ready to restore (LYD-351).
  // Person values holding the local user ("local", the "Me" of a local workspace) become
  // `target.userId` (LYD-350).
  // Ids are kept, except the Getting started page's (`plan.gettingStarted`, LYD-325): it takes
  // `gettingStartedId(target)`, so Home finds it, and its children and attachments follow. Its create
  // goes alone once its parents exist; a target with its own page refuses it and it keeps its id
  // (the server's first outcome per operation id makes a resumed run decide the same).
  // Pages and files another workspace already has (`summary.conflicts`: an earlier move, or one
  // still running in another tab) are copied again under new ids (`plan.copies`, derived from
  // the target and the old id, so a resumed run sends the same), with their children, rows,
  // relation values and attachments following; skipping them left their children refused.
  // `result.renamed` lists the document ids that changed (source → target), for the app's
  // per-device settings (LYD-349). Favorites (`plan.favorites`) are added in the trash step,
  // before anything is trashed, with ids the server mints.
  // A step is checkpointed (storage) only when the server took all of it, so a resumed run sends
  // what it refused again and is not ok either; the trash step waits until every body and
  // attachment is there, since a trashed page is read-only.
deterministicUuid(key, time)

// Desktop account service (main process ⇄ renderer; types + name + toWire)
accountService, AccountServiceContract { state, scope, setScope, signIn, signUp, signOut, workspaces,
  createWorkspace, request, collabToken, sync, retrySync; streams state, sync }, toWire(run) → Wire<T>

// HTTP
createApiClient({ baseUrl, token, fetch?, version?, client?, onOutdated?, onUnauthorized?, ended? }),
  ApiError (kind: network | server | auth | client; retryable; outdated (426 client_outdated); code
  from `{ error: { code } }` or Better Auth's `{ code }`),
  request options keepSessionOn401 (a 401 refusing the request, not the session) and timeoutMs
  (gives up with a "network" error, as if offline; for requests something waits on). `ended()`
  true (the session's state is "expired"): authenticated requests fail at once as a 401 "auth"
  error without the network, so an open window stops calling the core until the next sign-in.
  backoffDelay, sleep,
  createMutex
```
