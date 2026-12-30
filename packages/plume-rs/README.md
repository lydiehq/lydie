# Plume in Rust

A native engine for Plume that does exactly what the JavaScript one does. ProseMirror's JavaScript and
`packages/plume/src` are the reference: where they differ, the Rust is wrong. There is
`prosemirror-model` (without its DOM parser and serializer), `-transform`, `-state`, `-history`,
`-commands`, `-schema-list`, Plume itself (definitions, sessions, rules, commands, folds, find,
decorations, grids and HTML on the clipboard), Yjs, and the binding between the two with its host
(`packages/plume-yjs`). Not here: Markdown.

- `crates/plume-model`, `-transform`, `-state`, `-history`, `-commands`: the ports, function by
  function, of the versions in `package.json`; `plume-commands` has the list commands too. No
  dependencies. Their upstream tests are the packages' own under their own names.
- `crates/plume-engine`: Plume, file by file after `packages/plume/src`. `Host` is the object the
  JavaScript bundle puts on `globalThis.Plume`: the same methods with the same arguments. Its one
  dependency is `regress`, a backtracking engine for JavaScript's patterns over UTF-16. `src/shared` is the
  Yjs binding and `src/session/shared.rs` what a session does with it, both after `packages/plume-yjs`.
- `crates/plume-yjs`: Yjs 13.6.33 (not Yrs): documents, types, transactions, search markers, garbage
  collection, format V1, events, the undo manager and relative positions, function by function, giving the very
  bytes. An update in format V2 is read (`update_from_v2`), none is written. On `plume-model`'s strings and
  values only. An update that waits for another is kept as V1, where Yjs keeps V2: only tests write that.
- `crates/plume-ffi`: the C boundary, one call (`plume_call`: a method's name and bytes in, bytes
  out) and `plume_free`. The harness goes through it, and a host does: `dispatch` with
  `[1, {"type":"split"}]` answers with the Update's JSON.
- `harness`: random documents and operations through both engines, results compared as text.
- `cases`: what is replayed for ever, by `cargo test` (without JavaScript) and by `bun test`;
  `plume-cases` the same for Plume and `yjs-cases` for Yjs, by `bun test`.

## Status

As of 29 December 2026. No app uses this engine yet: the JavaScript one runs everywhere.

**In short:** for everything ported, no known document, edit or shared page gets another answer than JavaScript's,
other than what is listed under "What is compared less strictly" and "Where the Rust differs on purpose". That
is shown by comparing, not proven. Where both engines are wrong, comparing shows nothing: only the rooms do.

| Part                                                 | What has to pass                                                         | Where it stands                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------- |
| Documents, steps, state, history, commands, lists    | upstream's own tests, random cases, planted bugs                         | passes                            |
| Plume: definitions, sessions, rules, clipboard, find | every recording, random cases, planted bugs                              | passes                            |
| Yjs, to the byte                                     | random sessions of up to four replicas, planted bugs                     | passes                            |
| Shared pages: the binding and its host               | plume-yjs's own suite, random cases against the web editor, planted bugs | passes                            |
| People writing at once                               | everyone ends with one page (`Rooms`)                                    | passes, but for the faults below  |
| Speed and memory                                     | faster than JavaScript without a JIT, in less memory                     | measured on a Mac, not on a phone |

**What was run.**

- On the port of 77fdcdfd, all of CI's steps: 960 Rust tests, 389 recordings (2,694 steps), plume-yjs's own suite (99),
  its random changes of blocks while someone else types (both engines), and the rooms that were saved. Long fuzzers and
  rooms are left to the nightly run.
- The 122 bugs planted in the binding are all found, as of 77fdcdfd; those in Plume (125), Yjs (60) and ProseMirror (69)
  were on 61d4a4c8, by CI.
- On an earlier port a run of rooms with text beside blocks went over its time, and it is not known why.
- The 24-hour gates have **never run to their end**: both were stopped after 49 of 288 rounds, without a difference.
  The nightly job, an hour of each fuzzer with a new seed, is there in their place.
- Bugs made by `cargo-mutants`: none goes unnoticed in `diff.rs`; 6 do in `children.rs` and 4 in `state.rs`, of 203 in
  the two. At least one of these changes nothing.

**Known faults of shared pages.** They are in both engines or in the web editor, and `KNOWN` in
`harness/room-cases.ts` has a room of each that is in it.

- An undo can put a line back in another order for the others (yjs#857).
- A web editor released before the remedy for yjs#851 can stay behind, until the next change, when updates come out of
  order.
- Letters that reach the server after a change of blocks, in a line that had to be written again, are lost if the server
  forgets deleted lines at once (`packages/plume/SPEC.md`, "What is still lost").
- An undo that would leave a page no schema holds, after someone else changed what it takes back, locks that copy and
  is not sent.
- A cell of a table can be left without what it needs by odd input, and the engine then refuses the edit: 1 in 100 rooms
  of made-up actions, none of real ones.

**Speed**, against the same JavaScript without a JIT, as a phone's app has to run it: a keystroke 5 to 11 times as
fast, opening a page 1.2 to 2.7 times, find 6 to 116 times. A page of 10,000 paragraphs peaks at 36 MB, JavaScript's at
45 MB. Measured before 0808fc83, whose checks of whole characters are not in these numbers.

**Not covered:** a real phone, a real keyboard or input method, a page over a slow network, and Markdown, which is
not here. Of the newer releases of ProseMirror, what `packages/plume/upstream/ledger.json` says is to port.

## Commands

From `packages/plume-rs`; the harness finds the library through `CARGO_TARGET_DIR`, or in `target`. On a machine
others work on too, `cargo`, the gates and the fuzzers go through `scripts/heavy.sh`, and no fuzzer runs longer
than ten minutes: every night `.github/workflows/nightly.yml` runs each of them for an hour with a new seed,
which its log says.

```bash
cargo test                          # upstream's tests and the kept cases
cargo clippy --all-targets
cargo build --release               # the library the harness loads
bun run test:cargo                  # cargo test, and that nothing in it was skipped or lost
bun run test:native                 # kept cases, 5,000 new cases, the JSON codec, Plume; needs the library
bun run test:gate                   # every planted bug is found, told one by one; twenty minutes
PLUME_GATE_PART=1/2 bun run test:gate -t "Yjs binding"   # half of those in the binding, as CI does
bun run mutants --shard 0/8         # cargo-mutants on the ports
bun harness/fuzz.ts --minutes 10 --workers 4   # prints its seed; what differs goes to cases/
bun harness/gate.ts 1               # how many cases each planted bug takes to find
bun harness/fuzz-plume.ts --minutes 10 --workers 2   # the same for Plume; what differs goes to plume-cases/
bun harness/gate-plume.ts 1         # the bugs planted in Plume
bun harness/fuzz-html.ts --minutes 10     # made-up HTML through both readers and writers
bun harness/fuzz-yjs.ts --minutes 10      # sessions of Yjs replicas; `--mixed`: every other one is Yjs's
bun harness/gate-yjs.ts 1           # the bugs planted in Yjs
bun harness/fuzz-plume.ts --shared --minutes 10   # pages in Yjs, with the web editor on the other end
bun harness/fuzz-rooms.ts --minutes 10    # rooms of the web editor and both engines, which end with one page
bun harness/gate-shared.ts 1        # the bugs planted in the binding and its host
bun harness/host-suite.ts           # plume-yjs's own suite on this host
bun harness/bench-plume.ts --memory # what a page of 10,000 paragraphs takes, the whole process
bun harness/bench-plume.ts          # Plume's host against the JavaScript one without a JIT, and memory
cargo test -p plume-engine -- --nocapture   # every recording: pass, skip (why) or FAIL
bun harness/keep.ts                 # writes the cases that are kept without having failed
bun harness/bench.ts                # times against ProseMirror, with a JIT and without
```

## How the harness works

A case is a schema, a document and up to eight operations, all JSON (`harness/generate.ts`, from one seed).
Half of the operations change the document, and the next ones work on the result. Other cases are a
session (`harness/generate-session.ts`): an editor's state with a history, plugins and a clock of
its own, and up to sixteen transactions, commands, undos, changes from elsewhere and rebases, run by
`harness/session.ts` and `crates/plume-ffi/src/session.rs`. After each, the document, the selection,
the stored marks, the undo and redo depth, and every transaction's steps and maps are compared. `harness/runner.ts`
and `crates/plume-ffi/src/runner.rs` run the same operations and answer in the same words, and the
two texts must be equal byte for byte. That covers steps, maps, failures, content automata with the
order of their edges, how numbers and half surrogate pairs are written, and which nodes of the new
document are the very nodes of the old one (`shared`), which block keys will depend on.

A case that differs is made smaller (`harness/compare.ts`) and written to `cases/`. `harness/mutants.ts`
has the bugs planted in copies of ProseMirror to see that the harness would notice them. A new
operation goes into both runners and into the generator, with a planted bug that only it finds.

Plume is compared through its host. A case (`harness/generate-intents.ts`) is a definition, a document
and up to sixteen things a person, a collaborator or the app does. `harness/intents.ts` keeps a view on
what JavaScript answers, as an adapter would, so blocks are named by where they are in it. Every
answer (Updates, snapshots, copies, quotes) and the document after every step must be equal; at the
end every block is. `harness/definitions.ts` damages definitions and compares the loaders' problems by
path, and compares what each pattern of the definitions matches in made-up texts. The planted bugs
are in `harness/mutants-plume.ts`.

`crates/plume-engine/tests/recordings.rs` replays the recordings in `packages/plume/conformance` and
`packages/plume-lydie/conformance`.

With `PLUME_SOURCE=<another checkout>/packages/plume/src` the harness and the recordings take Plume and its
definitions from there, for when the one on disk is being worked on.

Yjs is compared by sessions (`harness/yjs-cases.ts`): up to four replicas edit fragments, elements, text,
arrays and maps, and give each other updates late, twice, out of order, merged and cut. After every step
the updates, the whole state (which has the delete set) and the state vector must be the same bytes, and at
the end the replicas have the same document. Each step can be the library's or Yjs's, so a mixed session is
held to the one Yjs has alone. The planted bugs are in `harness/mutants-yjs.ts`.

Shared pages are compared the same way as Plume's, through the host (`harness/generate-shared.ts`): a case is a
page as Yjs has it, and beside what the person does there is someone with the web editor's real binding
(`harness/peer.ts`, on `@tiptap/y-tiptap`), whose updates come late, twice and out of order, now and then with
content the definition has no place for. Both engines have the same client id and clock, and every answer, with
its updates and presence, the document and the encoded page must be the same after every step. The planted
bugs are in `harness/mutants-shared.ts`. `harness/relay.test.ts` puts this host behind the relay (`packages/sync/src/pages`).

### Rooms

`harness/rooms.ts` has two to four people, each with the web editor, the JavaScript engine or this one, who
write at once and get each other's changes late, twice and out of order. At the end everyone gets what they
lack, and then all must have the same Yjs state and show the same page, with no character cut in two.
The fuzzer judges that by itself: it does not need a second engine that does it right.

- Read-only, because the page the changes add up to does not fit the definition, is an ending of its own and is
  counted. What a locked page holds back is not compared.
- Anything else that ends apart fails the run. The room is made smaller, saved in `room-cases/` and run again
  with the JavaScript engine in this one's place, which says whose fault it is.
- `KNOWN` in `harness/room-cases.ts` lists what is known to end apart, each with a saved room. Every run
  prints the list and how often each came up, and fails when one of its rooms ends well: then it leaves the list.
- `--real` has people do only what a person can do in an editor; `--ordered` delivers in order; `--javascript`
  leaves this engine out; `--rooms <n>` ends after so many.
- The order of the marks on a text is not part of the page, as y-tiptap does not keep it.
- After someone else's change the same blocks are selected, fewer, or a caret, and never another block. That is asked
  of the page's own elements, not of an engine (`keeping`), and one that is wrong in both is found. `--stray` has blocks
  selected while the page holds text beside blocks or a block nobody knows. Not judged where a fold hides lines.
- A room in which something throws has no end to judge. It is saved in `room-cases/threw/`, with the stack, the turn
  and the clock, and fails the run. So does an error that a peer caught in the middle of a change and only told of, on a
  line that starts with `plume: ` (`harness/caught.ts`). Two requests no page can hold are refused, and are counted
  apart, by what asked for them (`isRefusal`).

What is compared less strictly:

- Members of an answer's objects may be in another order.
- Where Plume's JavaScript throws, the Rust must give an error, whatever its words, and the case ends.
- Problems in a definition's shape are compared by path. Their messages are Zod's; the loader's own
  are compared too.
- Attributes in documents have the type the definitions expect. JavaScript passes a number or a list
  on as a view's `text`; the Rust writes it as text, which is what the protocol says it is.

- A room's documents without the marks on inline objects, which y-prosemirror does not keep.
- The reason a page is read-only can end in half a character in JavaScript; here that is U+FFFD.

- An error's class, not its message, except for a failed step and a `ReplaceError`, whose messages
  a program gets as values.
- In `mergeUpdates`, which of an item and what was collected of it comes first is up to JavaScript's sort,
  whose engines differ from four updates on. The reference is given one sort (`harness/yjs.ts`).
- Yjs's replicas do not always end with the same bytes, and the Rust ends as they do: half a surrogate pair
  split off by one is U+FFFD there and whole elsewhere, and what was deleted with its parent is collected or
  not by the order it came in. The harness then asks for the same content, or for pairs nothing.
- Where one client id was used by two replicas, Yjs's lists can lead out of the document, to objects it has
  let go of; it goes on with those, or throws in the middle of its clean-up. The Rust uses their memory again
  and may end otherwise: two of some 33,000 such sessions. The fuzzer counts these apart (`crossed`), but
  not a panic, and prints the seeds. Give every replica an id of its own.
- Where ProseMirror never returns, the reference is given an error (`harness/modules.ts`): the
  fitter with a slice that is open at its end and has nothing left in it, and expressions of nested
  repeats that can be empty. The Rust returns an error there too.

Documents of the fuzzer are too short for the chunks long child lists are kept in
(`crates/plume-model/src/children.rs`). `cargo build --release -p plume-ffi --features tiny-chunks`
makes them three nodes long; fuzz that build as well when that file changes.

With `--features faults` the library can be told that reading a page or showing it fails (`src/faults.rs`), and the
shared fuzzer and the rooms take `--failing`: then it does so for a while, in JavaScript too. A page behind what is
shared is not to be written on, and is shown again with the next change. Whether a page fits is not failed: here that
reading gives no errors.

## Where the Rust differs on purpose

- A command is `command(state, run)` and returns an `Outcome`: refused, applies, or the transaction to
  dispatch. There is no view, so `endOfTextblock` is taken as at the block's end, as in JavaScript
  without a view, and there are no key tables.
- The clock is part of a state's configuration, so undo groups are the same for the same times.
- Positions are whole numbers. JavaScript goes on with a fraction in a step's JSON; here it is a
  RangeError.
- HTML nested over 2,000 levels, or that makes a page over 400 nodes deep, is a RangeError. Over 48 levels
  it is read on a thread with a stack of its own.
- A host may give a value where JavaScript takes a string of JSON (`open`'s `doc`, `applySteps`): it is read
  straight from the bytes, which takes less memory.
- An update whose clocks pass 2^53, or with a value nested over 1,000 levels, is refused.
- JSON nested deeper than 1,000 levels (some 500 nodes) is refused, so nothing recurses past the
  512 KB stack of a phone's thread. A schema that needs endless content fails after 200 levels.
- `validate` in an attribute's spec is a string of type names; functions do not cross. A `leafText` in
  JSON is what the function would return. `Hooks` gives both `leafText` and `toDebugString` in Rust.
- The fitter can put a node of type "text" with children and no text in a document, in a few odd
  schemas. JavaScript throws, or writes "undefined", where such a node is joined with other text;
  here it stays beside it.
- Attributes in a document that are no object count as given without any names.
- `ReplaceStep.MAP_BIAS` and custom step classes are not here.
- An error kept inside a change (`safely`) goes to standard error as a line that starts with `plume: `, not to a console.
- A definition's names (roles, folds) belong to the loaded definition. JavaScript keeps them by schema, so
  a second definition loaded on one schema changes the first.
- `load` takes a definition and gives a number for `open`'s `definition`; without one it is the standard
  definition. Tokens of code are not made here: a host sets the group `syntax` itself.
- A schema lives as long as the process: its types, marks and automata point at each other. A host opens
  a few.

## Shared pages

`openYjs`, `checkYjs`, `applyUpdate`, `applyUpdates`, `applyAwareness`, `setFocused`, `tick`, `state`, `stateVector` and `close` are
`createCollabHost`'s, and so is what an answer has besides: `yjs`, `awareness`, `editable`, `reason`, `gap`. Two
things are asked otherwise, and one is not there:

- `openYjs` needs `client`: the client id of this replica, a whole number from 1 to 2^32 - 1 out of the system's
  secure randomness, new each time a page is opened. Under an id that is in the page already it is refused.
  Yjs itself takes another at random when it sees its own in an update, without a word.
- `definition`, as `open` has it: the number `load` gave.
- There is no `onUpdate` and no `onAwareness`: the answers carry the same.
