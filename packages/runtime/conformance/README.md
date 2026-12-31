# Conformance

What every operation does, recorded so that any core and any store can be held to it. A recording is a
workspace as it starts, what is asked of the runtime step by step, and everything that then changes. A
store in another language, or the whole core in one, is right when it plays them all.

It is the arrangement the editor (`packages/plume`) and the screens (`packages/contract/src/screens`)
have. Here the recordings are made by the TypeScript core on the in-memory ports, and the tests play
them there and on SQLite (`packages/store/src/conformance.test.ts`).

## The parts

- `recordings/operations/`: one per operation, in a hosted workspace, so with what is queued for upload.
  Whatever can be undone is undone and done again.
- `recordings/refusals/`: one per operation, with what it refuses and in which words.
- `recordings/stories/`: what takes several operations: order among siblings, subtrees in the trash,
  relations, automations, links through a rename, sessions.
- `recordings/found/`: what the fuzzer found that is **not** as it should be, each with an `about`, until it is
  fixed. They hold what the core does today. There are none now.
- `seeds/`: the workspaces they start from, every row given.

`operations.ts`, `refusals.ts`, `stories.ts`, `regressions.ts` and `findings.ts` are the scripts. A step of
`regressions.ts` has a `must`: what is right, written by hand from what the operation is for (a row, a refusal,
"the workspace is as it was after that step"). Recording stops where the core does something else. A bug
that is fixed goes there from `findings.ts`. `bun run conformance`
records them again, and a change that is meant shows in the diff. Never edit a recording by hand. The tests
fail when a recording is not what the scripts give, when an operation has no recording that succeeds, and
when a refusal in the source is in none of them (`OUT_OF_REACH` lists those no workspace can lead to).

A recording is a specification. Before recording again, see which differ and why; a changed expectation is
reviewed apart from the code that needs it, and says why the old one was wrong. Never record everything again to make
code pass. (The repository's AGENTS.md, "Checks".)

## A recording

```jsonc
{
  "name": "doc.move",
  "mode": "hosted", // "local": nothing is queued for upload
  "seed": "workspace", // or null: an empty store
  "steps": [
    {
      "do": "execute",
      "operation": "doc.move",
      "input": {},
      "as": { "actor": {}, "scopes": [], "session": "s1", "stack": "agent" }, // where not u1's own
      "expect": {
        "output": {},
        "error": { "code": "not_found", "message": "…" }, // instead of an output
        "changes": { "documents": { "set": [], "gone": [] } }, // whole rows, by table
        "events": [],
        "stack": { "undo": "Move a document", "redo": null }, // where it moved
      },
    },
  ],
}
```

Besides `execute` a step is `transaction` (several operations, one undo step), `undo`, `redo`, and `wait`
(so much time passes). `recording.ts` has the types. What is not in `expect` did not happen: a refused step
without `changes` must leave every row as it was.

`changes` covers every table an operation writes: the entities, and also `links`, `blocks`, `versions`,
`history` (the undo journal), `activity` and `uploads`. A file changed on disk is recorded as the
operations the file bridge runs for it, by the actor `system:file-bridge` and off the undo stacks.

## Rules for comparing

- **Ids are counted.** The nth id minted while a recording plays is `00000000-0000-7000-9000-` and n in
  twelve digits. So the order in which a core mints them is part of what is recorded.
- **Time is counted.** The clock starts at 2027-01-05T09:00:00.000Z and moves one second before each
  step. `wait` moves it by its `ms` instead. Run in UTC: automations use the local day.
- **Null and left out are the same** in a row's columns, though not inside `properties` or `config`.
- **Rows have no order**, except by key. Lists in outputs do, but `deletedIds`, `restoredIds`,
  `purgedIds` and `updated` are sets.
- **Search** is compared by which pages are found, not by rank or snippet. A step with `excerpts` also
  compares the snippets, which both stores give whole for a page of at most sixteen words.
- **Words.** A refusal's message is compared, unless the input did not fit the operation's schema: those
  words are the validator's. The code `thrown` is an error that is no refusal.

`play.ts` and `recording.ts` do all of this. A core in TypeScript need not repeat it.

## Another store

Give the harness a `Host` (`host.ts`): the ports `db`, `search` and `versions`, `dump()` with every row as
the contract's entities, and `addWorkspace(row)`, which has no port. Seeds are loaded through the ports.

```ts
import { replay } from "@lydie/runtime/conformance";
import { readRecordings, readSeed } from "@lydie/runtime/conformance/files";

for (const [name, recording] of readRecordings()) {
  const seed = recording.seed ? readSeed(recording.seed) : null;
  expect(await replay(recording, seed, await openEmptyHost(recording.mode))).toBeNull();
}
```

`packages/store/test/conformance-host.ts` is one over SQLite. It also checks what the store keeps beside
its rows (search index, derived tables), which no recording can know.

## Another core

A core in another language reads the JSON itself. It needs an actor, a clock and a source of ids that can
be set from outside, named undo stacks, a way to put a seed's rows in, and a dump. For each step it runs
the action, dumps, takes the rows that differ from the dump before, and compares by the rules above. Begin
with `operations/`, where a failure names its operation.

## The proof in JavaScriptCore

`apps/ios-core-proof` runs this TypeScript over a database in Swift. It plays the screens' recordings
already, and could play these the same way. This has not been built.

1. A `js/conformance.ts` beside `js/replay.ts` adds one call to the core (`addCalls`): given a recording and
   its seed as JSON, open an empty store on the host's SQLite, make the `Host` of
   `packages/store/test/conformance-host.ts` from it, and answer with what `replay` answers: null, or the
   step and the first difference. That file and `play.ts`, `replay.ts`, `host.ts` and `recording.ts` run
   without Bun or Node. `files.ts` does not, so Swift reads the folders.
2. Swift passes the files in one at a time and reports a line for each, as its self test does. The clock and
   the ids are the harness's, so nothing is asked of the host for them. Set `TZ` to UTC before the context
   is made.
3. `workspace.export` streams its zip, and the bare context has no `ReadableStream`: give it one, or leave
   out the two recordings of that operation and say so.

What this would test is the seam that is different there: PowerSync's adapter over Swift's SQLite, its
transactions and savepoints, and the web's globals. The handlers are the same code.

## The fuzzer

`packages/store/test/fuzz.ts` makes random operations that fit the workspace as it stands
(`fuzz/generate.ts`) and checks four things:

- **Stores**: the in-memory ports and SQLite must agree on every output, refusal, event and row.
- **Undo**: each change is undone and done again at once. What people see (`visible` in `fuzz/compare.ts`)
  must be as before it, and then as after it.

- **Two people**: one changes things and undoes, the other changes things in between. An undo never replaces a
  value the other one wrote after it (`fuzz/interleave.ts`), and is not refused where there was no other.
- **Uploaded**: an undo goes to the server with a fingerprint of what it found. A server that keeps rows as Postgres does (keys in
  another order, settings without their defaults and with one that is gone) must take every undo of someone
  who works alone, also with its clock ten minutes ahead or ten days behind (`fuzz/uploaded.ts`; each kind of value: `packages/store/src/undo-fingerprints.test.ts`).

An error that is no refusal (`internal` or `thrown`) is a failure too, though both stores agree on it.

```sh
bun test/fuzz.ts --minutes 10 --workers 4          # in packages/store
bun test/fuzz.ts --seed 7 --check two --save    # one check; writes what it finds to found/
bun conformance/fuzz/gate.ts                       # here: plants the bugs of fuzz/mutants.ts
```

A failure is made as small as it gets and printed. If it is a bug, add it to `findings.ts` with a
`signature`, so that the next run passes over it. A signature is a pattern: while a finding is open, another
bug that looks the same is passed over as well.

Both stores run the same handlers, so the first check says nothing about those. The recordings do, and the
undo check in part. A core in another language is fuzzed against this one with `runBoth`, whose sides may
each bring a core of their own (`Side.core`). The gate does that with its planted bugs: the recordings
find every one, and some thousand random cases find most. What those miss needs several rare things in a row (an option
renamed that a filter names, then undone; saves spread over more than ten minutes), so write a story for
such a thing and do not count on the fuzzer.
