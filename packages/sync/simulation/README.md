# Sync simulation

Several devices and a server in one process and one thread, with every clock, timer, random number,
request and disk write decided by a seed. A run plays a plan (who does what, when, and what goes wrong),
lets everything heal, and checks what must be true whatever happened. The same plan gives the same run,
down to the digest it prints.

## The facts

Once everyone is back, signed in, online and quiet (`facts.ts`, with the kinds of failure of each):

- **together**: every copy holds the same pages, titles and text, and only what its person may see.
- **kept**: nothing a person typed or did and saw accepted is lost, whatever was killed, full or offline in
  between. Text the core has had for 1.5 seconds survives a kill, unless the disk refused it.
- **sent**: nothing is left unsent, without a restart or another edit. Three minutes is the most it may take.
- **once**: what a person did happens once, and a refusal is told once.
- **undo**: an undo never replaces what someone else wrote later.
- **closed**: no timer, socket, request or write outlives close, and the app does close.
- **heard**: no error goes unheard, nor is one only caught and logged (`sync: `, `plume: `).
- **calm**: an expired token alone, or a download that broke once, is never told to the person. An expired
  token is looked for in every plan, the rest only in those where nothing else goes wrong (`TOLD` in `run.ts`).

## Run it

From `packages/sync`:

```bash
bun run simulate --seed 7 --log          # one seed, with everything that happened
bun run simulate --plan simulation/found/<name>.json   # a saved plan; exits 1 when it goes wrong
bun run simulate --minutes 5 --workers 3 --out <dir>   # many seeds; the first plan of each kind of
                                         # failure is made small and saved in <dir>
bun run simulate:gate                    # plants each bug of mutants.ts and says what finds it
```

A worker plays six to ten seeds a second. `nightly.yml` plays new ones for an hour.

## `found/`

Each plan that ever went wrong, played by `found.test.ts` in `bun run test` at eight seeds: how long each
thing takes comes from the seed, and one alone may stop telling after a change elsewhere. A plan stays
fixed. One that is still wrong is in `known.ts` with its reason, and must leave it once it is fixed.
What only the released editor does is known only there: the plan is played again with this version's editors,
and must go well.

A new failure: save its plan here first and see the test fail. If the simulation itself was wrong, correct
that and save nothing.

## What is built

- `world.ts`: virtual time, the queue of what happens next, seeded randomness. It replaces the globals of
  its own process, before anything else is loaded, because PowerSync, Hocuspocus and Yjs take no scheduler.
  Work belongs to the app that started it, so an app can be killed, and what it does after closing is seen.
- `disk.ts`: PowerSync's own client on SQLite in memory. Slow answers, a full disk, a kill that loses what
  was not committed.
- `network.ts`: requests, the download stream and sockets. Lost, answered in vain, sent twice, refused, cut
  with or without a word. Order: requests overtake one another, and `hold` keeps one message back while
  everything on the other ways passes it. Within one socket or download nothing overtakes, as TCP promises.
- `server.ts`: the simulated service. `device.ts`: the app, put together with `createHostedBackendParts`.
- `page.ts`: a page as the web has it, or as a phone: a view with a document of its own behind the relay of
  `src/pages`, which is what `openText` of `@lydie/host` runs on. `typist.ts`: typing as
  transactions in an editor bound to the page as each app binds it: the web's, the phone's, and the web editor
  of the released versions (`released`), which people go on using beside this one.
- `plan.ts` makes plans, `run.ts` plays and checks them, `shrink.ts` makes them small.

A phone's own workspace has no sync and is not here: `packages/host/test/typing-kill.test.ts` kills a real
process while someone types in one.

## What is assumed about the server

- An uploaded operation runs again through `@lydie/runtime`. One with a known id is answered as before
  and not run. The upload answers `applied` or `rejected` for each.
- A person sees private pages of their own and all shared ones, unless given a level on a page. That level
  covers the one page, not those under it.
- Changes reach the download 1 to 120 ms later, as one bucket for each person. A write checkpoint is
  confirmed once the changes before it are in the bucket.
- Page text is a Hocuspocus that refuses with `unauthenticated` or `forbidden`, tells of changed access,
  and keeps all text through a restart.
- A sync token is good for five minutes. A download stream ends after two minutes or more, at the latest with its token, and one
  asked for later is refused with a 401. Session tokens last until they are revoked.
- An app that is suspended does nothing, and finds its connections gone when it goes on.

## Not covered

Several tabs, a download that arrives in parts, blobs coming down, Markdown bodies, events of a native view
that are lost, and two versions of the app at once. That PowerSync's queue is only emptied once the log is
(`connector.ts`) is not told by any plan: the moment between is too short.
