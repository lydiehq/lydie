# AGENTS.md - plume-rs

The native engine for Plume, checked against ProseMirror and `packages/plume/src`. Read `README.md` first. Licence: MIT, with
the notices of ProseMirror and Yjs in `LICENSE-prosemirror` and `LICENSE-yjs`.

- ProseMirror's JavaScript is the reference, quirks included. A difference is fixed in the Rust,
  never by comparing less; if a comparison has to be loosened, the README says what and why.
- Keep the shape of the JavaScript, so a function can be read beside its original and an upstream
  change can be carried over. Where JavaScript throws, return an `Error` of the same kind; a panic is
  a bug.
- Which `Arc` it is matters: return the same node, fragment or mark set where JavaScript does.
- Text is UTF-16 (`Str`). No serde_json for documents: it refuses half a surrogate pair.
- `regress` (JavaScript's patterns) is the only dependency; do not read or copy the `prosemirror`
  crate or other ports.
- A change to `packages/plume/src` or its definitions is carried over in the same change: `cargo test`
  replays the recordings, `bun harness/fuzz-plume.ts` finds the rest. A new intent, command or host
  method goes into `generate-intents.ts` with a planted bug.
- After a change: `cargo test`, `cargo clippy --all-targets`, `cargo build --release`, `bun run test:native`,
  `bun run test:gate` (slow), and a few minutes of `bun harness/fuzz.ts`, `fuzz-plume.ts`, `fuzz-html.ts` and `fuzz-yjs.ts`.
- Yjs is the reference for `plume-yjs`, down to the byte: search markers and the order of clean-up change what is
  written. Do not read Yrs for it. Something new goes into `yjs.ts`, `yjs.rs` and `yjs-cases.ts`, with a planted bug.
- `packages/plume-yjs` is the reference for `src/shared` and `session/shared.rs`, and what is written to Yjs is
  compared as bytes. Which value it is matters there too (`strict_eq`): Yjs compares attributes with `===`. A
  change there goes into `generate-shared.ts` with a planted bug, and `bun harness/fuzz-plume.ts --shared` and
  `bun harness/fuzz-rooms.ts` run for a while.
- When the pinned ProseMirror or Yjs versions change, the tests under `tests/upstream` and the code follow in the
  same change.
- `package.json` makes the harness a workspace package: the repository's `test` and `typecheck` run
  only what needs no library. CI runs `test:cargo` (which counts against `harness/floors.json`) and `test:native` too,
  and both fail without Rust: they never skip.
- Something new in state, history or commands goes into `session.ts` and `session.rs`, the generator and
  the planted bugs, as operations on a document do.
