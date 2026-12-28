# AGENTS.md - @lydie/host

What a native app needs above the core packages and below its screens, the same for every platform:
the workspace of a device, images and photos, and what the screens' drivers are given. No UI and no
platform: the app passes its files, keychain and system sheets in. The iOS app runs it in
JavaScriptCore. Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `runtime`, `store`, `sync`, `markdown`, `plume`, `plume-lydie`, `plume-yjs`; `@lydie/editor`
in tests only. `scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- No `node:` or native module in `src/`. What a platform does is a type here and an argument.
- What a screen shows is a driver in `@lydie/contract/screens`. This package gives it its ports.
- A rule the app must not forget (what happens at sign-out, on coming to the foreground, on leaving a
  page) is a function here with a test, which the app calls. It is not left to a view.
- Files are written by the names the released apps use: databases, keychain items, layouts. Do not rename them.

## Public API

`src/index.ts` exports all of it; what an app has to call, and when:

| When                                | Call                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| Start                               | `createCoreHost`, `createCaptures`, `createNotificationTaps`, `createPassages`           |
| A workspace opens                   | `onRefusal(hosted.status, …)`, `createVisits(core)`; `createCaptures` hears of it itself |
| The app leaves, and comes back      | `leaveForeground`; `hosted.resume()` and `captures.foreground()`                         |
| A page shows                        | `visits.shown(id)`, `prefetchInside(core, id)`, `openText(hosted, id)`                   |
| It slides away, is covered, is gone | `text.leaves("slides" \| "covered" \| "removed")`                                        |
| Signing out, and in as someone else | `signOutHere`, `accountChanged`                                                          |

- `@lydie/host/editor`: what the tools around the text offer, where a link leads (`whereLinkGoes`), comments
  as decorations. `/editor/local-text`: the text of a page on this phone for a native view (`openLocalText`: shows, saves,
  keeps what could not be written); it and `/editor/plume-session` load the parser.
- `@lydie/host/engine/plume`, `/engine/plume-hosted`: the entries of the two engine scripts (`bun run build:plume`).
- `@lydie/host/testing`: a phone for tests (keychain, databases, a network to cut) and the native view's side.

## Tests

`bun --filter=@lydie/host run test`, on the store's Node driver. `test:live` needs a hosted server.
`test/capture-kill.test.ts` kills a real process between saving a shared item and removing it.
`test/screens/` has the screens' shared functions (`@lydie/contract/screens`) over a real store and a signed-in
phone: what the recordings, which run in memory, do not reach.

## Speed

`bun run speed` (`test/speed`) does what a person does, through the drivers, the store and sync, over SQLite in
the same process and without compiled JavaScript, as on the phone. `--size small|daily|large` (200, 5,000 and
50,000 pages; the last through `scripts/heavy.sh`), `--check` fails over a budget (`budgets.ts`; nightly.yml runs
it), `--plans` lists what SQLite reads from end to end or sorts, `--show 'set a value'` what a measure spends its
time on, `--jit` measures as in a browser. The workspaces are made once and kept in `~/Library/Caches/lydie-speed`.

- Times are this thread's processor time, told by the pace of an M3 (`measure.ts`). `PHONE` in `budgets.ts` is an
  estimate until the same measures have run on a device. SQL counts as the core's here; on the phone it has threads
  of its own.
- A budget is what a person needs. Code that misses one goes in `KNOWN` with its reason, and leaves it when it is
  fixed: the check fails on an entry that is within its budget.
- A new screen or query gets a line in `walk.ts`.

### On a phone

`PHONE` is to be the median of phone ÷ M3 over the measures. `walk.ts`, `measure.ts`, `budgets.ts` and `seeded.ts`
name no platform, so the app's bench script can run them. For whoever has `apps/ios`:

1. `js/database.ts`: let `HostAdapter` take `heard?: (statement: Statement) => void`, called when `sqlRun` answers,
   with the SQL, the parameters, the number of rows, whether the connection writes, and the milliseconds from call
   to answer. `openStore` passes it on, with the retention of `KEEP_ALL` (`workspace.ts`), or the maintenance
   deletes a history that is made to be of January.
2. `js/bench.ts`: a call `speed({ path, seeded, only, samples })` that runs `walk` with `createResults()`, an empty
   `seen`, and a `Device`: `open(heard)` copies the file at `path` to a new name (`native("file.copy", …)`, a new
   native call; without it use `samples: 1`) and opens that `"synced"`; `clock.start` is `performance.now()` (SQL has
   threads of its own there, so what a person waits is the wall clock), `turn` a `setTimeout` of 0, `pace` 1, `tidy`
   nothing, `letterMs` 150. Leave `syncFrom` out. Answer `results.summary()`.
3. `Harness.swift`: `-measure speed` beside `-measure`, on `Core(script: Scripts.bench, …)` without a workspace open.
   Call `speed`, write the answer to `Documents/speed.json` and print one line a measure: name, `ms`, `settledMs`,
   `sqlMs`, `statements`, `reruns`.
4. The workspace is not made on the phone. `bun run speed --size daily` leaves `daily-*.sqlite` and `daily-*.json`
   (`seeded`) in the cache folder. Put both in `Documents`: `xcrun devicectl device copy to --domain-type
appDataContainer --domain-identifier <bundle id>`, or `cp` into `simctl get_app_container <udid> <bundle id> data`.
5. A Release build with `HARNESS`, on a device that is cool and not in Low Power Mode, three times. A simulator proves
   the wiring only: it runs at the Mac's speed.
6. Compare with `bun run speed --size daily --json`, by `ms` for screens, views and search and by `settledMs` for
   operations. Set `PHONE` to the median and write the device beside it. A measure far from the median (over twice)
   has a cost only the phone has, such as rows crossing from Swift: say it here.
