# AGENTS.md - @lydie/publishing

The publishing engine: runs publications (a document, or a document and its subpages, sent to one
connection) through connectors, over a host port. The engine decides every remote write by
comparing the destination with what it would write, so runs are idempotent, remote edits are
noticed, and conflicts become diverged items instead of overwrites. A host provides the storage,
the documents, the credentials and the scheduling: the hosted core over Postgres, a folder
workspace over its own files.

What exists now is the port (`PublishingHost`) and the row types; the engine follows.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `@lydie/runtime`, `@lydie/markdown`, `@lydie/connectors-sdk`.
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- No SQL and no filesystem here: depend on the `PublishingHost` port only. Ports are
  domain-level, and members added later are optional (`?`) with a fallback.
- Credentials are opened only through `connections.credentials`; nothing else reads secrets.
- Bodies are written only through `documents.mergeBody`, which never overwrites a concurrent edit.
- The values in the const arrays of `rows.ts` are stored by hosts: changing one needs a migration
  in every host.

## Public API

`src/index.ts`:

```ts
// rows.ts
(itemStates, runStatuses, runActions, runTriggers, runStepStatuses, connectionStatuses);
(ItemState, RunStatus, RunAction, RunTrigger, RunStepStatus, ConnectionStatus, RunStep);
(Connection, Publication, PublicationItem, ItemPatch, NewItem, Run, ScopeDoc);

// host.ts
PublishingHost; // runs, connector, connections, actor,
// documents, items, links, assets, policy
(RunActor, BodyMerge, RunFinish, RunRetry, ConnectionContextInput, NewDocument);
```

## Tests

```bash
bun --filter=@lydie/publishing run test
```
