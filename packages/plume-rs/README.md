# Plume in Rust

A native engine for Plume that does exactly what the JavaScript one does. ProseMirror's JavaScript is the
reference: where they differ, the Rust is wrong. So far there is `prosemirror-model` (without its DOM
parser and serializer), `-transform`, `-state`, `-history`, `-commands` and `-schema-list`; Plume
itself is not here.

- `crates/plume-model`, `-transform`, `-state`, `-history`, `-commands`: the ports, function by
  function, of the versions in `package.json`; `plume-commands` has the list commands too. No
  dependencies. Their upstream tests are the packages' own under their own names.
- `crates/plume-ffi`: the C boundary, one call (`plume_call`: a method's name and bytes in, bytes
  out) and `plume_free`. The harness goes through it.
- `harness`: random documents and operations through both engines, results compared as text.
- `cases`: what is replayed for ever, by `cargo test` (without JavaScript) and by `bun test`.

## Commands

From `packages/plume-rs`; the harness finds the library through `CARGO_TARGET_DIR`, or in `target`.

```bash
cargo test                          # upstream's tests and the kept cases
cargo clippy --all-targets
cargo build --release               # the library the harness loads
bun test ./harness --timeout 120000 # planted bugs, kept cases, 5,000 new cases, the JSON codec
bun harness/fuzz.ts --minutes 60 --workers 4   # prints its seed; what differs goes to cases/
bun harness/gate.ts 1               # how many cases each planted bug takes to find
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

What is compared less strictly:

- An error's class, not its message, except for a failed step and a `ReplaceError`, whose messages
  a program gets as values.
- Where ProseMirror never returns, the reference is given an error (`harness/modules.ts`): the
  fitter with a slice that is open at its end and has nothing left in it, and expressions of nested
  repeats that can be empty. The Rust returns an error there too.

Documents of the fuzzer are too short for the chunks long child lists are kept in
(`crates/plume-model/src/children.rs`). `cargo build --release -p plume-ffi --features tiny-chunks`
makes them three nodes long; fuzz that build as well when that file changes.

## Where the Rust differs on purpose

- A command is `command(state, run)` and returns an `Outcome`: refused, applies, or the transaction to
  dispatch. There is no view, so `endOfTextblock` is taken as at the block's end, as in JavaScript
  without a view, and there are no key tables.
- The clock is part of a state's configuration, so undo groups are the same for the same times.
- Positions are whole numbers. JavaScript goes on with a fraction in a step's JSON; here it is a
  RangeError.
- JSON nested deeper than 1,000 levels (some 500 nodes) is refused, so nothing recurses past the
  512 KB stack of a phone's thread. A schema that needs endless content fails after 200 levels.
- `validate` in an attribute's spec is a string of type names; functions do not cross. A `leafText` in
  JSON is what the function would return. `Hooks` gives both `leafText` and `toDebugString` in Rust.
- The fitter can put a node of type "text" with children and no text in a document, in a few odd
  schemas. JavaScript throws, or writes "undefined", where such a node is joined with other text;
  here it stays beside it.
- Attributes in a document that are no object count as given without any names.
- `ReplaceStep.MAP_BIAS` and custom step classes are not here.
- A schema lives as long as the process: its types, marks and automata point at each other. A host opens
  a few.
