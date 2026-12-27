# Sync simulation

Several devices and a server in one process and one thread, with every clock, timer, random number,
request and disk write decided by a seed. A run plays a plan (who does what, when, and what goes wrong),
lets everything heal, and checks what must be true whatever happened. The same plan gives the same run,
down to the digest it prints.

Parked, and not part of `bun test`, `typecheck` or CI. Nothing in `src` was changed for it.

## Run it

From `packages/sync`:

```bash
bun simulation/cli.ts --seed 7 --log                     # one seed, with everything that happened
bun simulation/cli.ts --plan simulation/found/<name>.json   # a saved plan; exits 1 when it goes wrong
bun simulation/cli.ts --from 1 --seeds 1000 --out <dir>  # many seeds; the first plan of each kind of
                                                         # failure is made small and saved in <dir>
```

`--no-shrink`, `--steps n` and `--devices n` do what they say. A seed takes a second or two.

## What is built

- `world.ts`: virtual time, the queue of what happens next, seeded randomness. It replaces the globals of
  its own process, before anything else is loaded, because PowerSync, Hocuspocus and Yjs take no scheduler.
  Work belongs to the app that started it, so an app can be killed.
- `disk.ts`: PowerSync's own client on SQLite in memory. Slow answers, a full disk, a kill that loses what
  was not committed.
- `network.ts`: requests, the download stream and sockets. Lost, answered in vain, sent twice, refused, cut.
- `server.ts`: the simulated service. `device.ts`: the app, put together with `createHostedBackendParts`.
  `typist.ts`: typing as editor transactions.
- `plan.ts` makes plans, `run.ts` plays and checks them, `shrink.ts` makes them small.

Checked at the end: no device is stuck; rows and page text are the same everywhere; every logged change
was answered, and a refusal told once; nothing is made twice; typed text is there or kept as unsent; undo
leaves other people's renames alone; the app closes and leaves no timers; no unhandled errors.

## What is assumed about the server

- An uploaded operation runs again through `@lydie/runtime`. One with a known id is answered as before
  and not run. The upload answers `applied` or `rejected` for each.
- A person sees private pages of their own and all shared ones, unless given a level on a page. That level
  covers the one page, not those under it.
- Changes reach the download 1 to 120 ms later, as one bucket for each person. A write checkpoint is
  confirmed once the changes before it are in the bucket.
- Page text is a Hocuspocus that refuses with `unauthenticated` or `forbidden`, tells of changed access,
  and keeps all text through a restart.
- A download stream ends after 2 to 15 minutes. Session tokens last until they are revoked.

## Found so far

Each fails when played (`expect` is the kind of failure). None is fixed.

- `error-stays-after-a-lost-checkpoint-request`: PowerSync's request for a write checkpoint fails once. The
  retry succeeds but never clears `uploadError`, so the status is "error" with nothing left to send.
  Smallest fix: `syncStateOf` and `errorOf` in the store do not go by `uploadError`; the engine keeps its own.
- `text-of-a-closed-page-waits-for-a-restart`: text typed in a page closed before it was sent goes up only
  when the page is opened again or the app starts, as `pushPending` runs only in `start`. Smallest fix: run it
  each time sync catches up, one at a time.
- `text-lost-when-the-last-write-fails`, `text-lost-when-the-disk-is-full-at-quit`: the write made as a page
  closes fails, and `letGo` in `collab.ts` drops the document all the same. Smallest fix: write again
  before letting go while `entry.behind`.
- `undo-takes-back-a-later-rename`: undoing a rename puts the old title over one another person gave since.
  The cause was not traced.
- `offline-after-a-server-restart`: one device still says "offline" 15 minutes after a 20 s restart. Not
  traced; it may be the simulated server's fault.

## What remains

- Trace the last two above.
- Declare what it uses: `better-sqlite3` (and its types, the one type error here), `@lydie/runtime`,
  `@powersync/shared-internals` and ProseMirror are found only because other packages install them.
- Prove the checks: the three known bugs with their fixes taken out (a failed local write, a page reopened
  at once, a refused file that blocks the others), and a planted bug for each check.
- Play `found/` in a test, and a number of seeds every night.
- Measure round trips and bytes for large uploads (3,000 pages took 99 s).
- Not covered: the phone's relay between its web view and the core, several tabs, a download that arrives in
  parts, blobs coming down, and Markdown bodies.
- The same plans against the real service need its clock, timers and ids replaced in the same way, a
  database in the process, and its download in place of `rowsFor`.
