# AGENTS.md - @lydie/publishing

The publishing engine: runs publications (a document, or a document and its subpages, sent to one
connection) through connectors, over a host port. The engine decides every remote write by
comparing the destination with what it would write, so runs are idempotent, remote edits are
noticed, and conflicts become diverged items instead of overwrites. A host provides the storage,
the documents, the credentials and the scheduling: the hosted core over Postgres, a folder
workspace over its own files.

The hosted core is the first host. `src/memory.ts` is a host in memory, for the engine's tests.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `@lydie/runtime`, `@lydie/markdown`, `@lydie/connectors-sdk`.
`scripts/check-boundaries.ts` is authoritative and runs in CI. External: `zod` (tests only,
for the fake connector's schemas).

## Rules

- No SQL and no filesystem here: depend on the `PublishingHost` port only. Ports are
  domain-level, and members added later are optional (`?`) with a fallback.
- Credentials are opened only through `connections.credentials`; nothing else reads secrets.
- Bodies are written only through `documents.mergeBody`, which never overwrites a concurrent edit.
- The values in the const arrays of `rows.ts` are stored by hosts: changing one needs a migration
  in every host.
- Keep the order of the engine's host calls: the step log and the order of item updates are what
  hosts and their tests see, and the publish markers (`state: "publishing"`, `pendingSince`,
  `pendingHash`) must be durable before `session.publish` is called, so a crash after a remote
  create is adopted instead of repeated.
- Statuses move only along the transition tables in `rows.ts`, and hosts enforce them with a
  compare and set: a run's end and retry count only under the claim (`attempt`) that ran it, and
  an item is written only from the state the run read. A write that finds the row moved changes
  nothing; the engine then leaves that run or item to whoever moved it.
- A destination deleted there is never proposed (a pull request would put it back); keeping the
  deletion (`keepRemote`) leaves the item unpublished with a `keptAt` marker, and only manual runs
  publish it again.
- Automatic runs (`auto`, `poll`) never put out what was taken down: a page unpublished with its
  publication (pages added since included), one that left it (trashed, moved, no longer readable) or
  one the destination refused to take down waits for a manual run. Only the publication's own
  filter takes a page down and puts it out again by itself. `divergence.reason` on the item says
  which (`left`, `filtered`, `refused`; null for the whole publication); a row without one counts
  as taken down.
- A run whose requester can no longer read the publication's page pauses: it publishes nothing and
  takes down only what is in the trash. Pages missing from their scope are otherwise taken down,
  and someone leaving the workspace must not do that.
- Time, ids and jitter come from the host (`clock`, `ids`, `random`), with the system's as
  fallbacks. The engine uses no Node API.

## Public API

`src/index.ts`:

```ts
// rows.ts
(itemStates, runStatuses, runActions, runTriggers, runStepStatuses, connectionStatuses);
(itemTransitions, canMoveItem, itemStatesInto, openItemStates);  // where an item may move
(runTransitions, canMoveRun, runStatusesInto, finishedRunStatuses); // where a run may move
(ItemState, RunStatus, RunAction, RunTrigger, RunStepStatus, ConnectionStatus, RunStep);
(Connection, Publication, PublicationItem, ItemPatch, NewItem, Run, ScopeDoc);

// host.ts
PublishingHost; // runs, connector, connections, actor,
// documents, items, links, assets, policy
(RunActor, BodyMerge, RunFinish, RunRetry, ConnectionContextInput, NewDocument);

// engine.ts
runPublication(host, runId, { signal? }): Promise<RunOutcome>   // one run, safe to repeat
RunOutcome                                       // { status: RunStatus | "retry" | "skipped", retryAt? }
backoffMs(attempt, retryAfterMs, baseMs, random?)
```

`src/memory.ts` (not exported; `engine.test.ts` imports it):

```ts
createMemoryHost({ connectors, clock?, ids?, random?, policy?, fetch?, linkBase? }): MemoryHost
MemoryHost, MemoryHostState, MemoryHostOptions, MemoryDocument   // state: the rows, as Maps
```

## Tests

```bash
bun --filter=@lydie/publishing run test
```

`src/engine.test.ts` runs the engine over the memory host against a small fake destination in the
file: publish and republish, adopting a create that crashed, divergence (both changed, exists,
deleted there), pulls that merge or conflict, import, retries and failures, unpublishing.
