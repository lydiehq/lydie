# AGENTS.md - plume-rs

The native engine for Plume, checked against ProseMirror. Read `README.md` first. Licence: MIT, with
ProseMirror's notice in `LICENSE-prosemirror`.

- ProseMirror's JavaScript is the reference, quirks included. A difference is fixed in the Rust,
  never by comparing less; if a comparison has to be loosened, the README says what and why.
- Keep the shape of the JavaScript, so a function can be read beside its original and an upstream
  change can be carried over. Where JavaScript throws, return an `Error` of the same kind; a panic is
  a bug.
- Which `Arc` it is matters: return the same node, fragment or mark set where JavaScript does.
- Text is UTF-16 (`Str`). No serde_json for documents: it refuses half a surrogate pair.
- No dependency is needed so far; do not read or copy the `prosemirror` crate or other ports.
- After a change: `cargo test`, `cargo clippy --all-targets`, `cargo build --release`, `bun test ./harness
--timeout 120000`, and a few minutes of `bun harness/fuzz.ts`.
- When the pinned ProseMirror versions change, the tests under `tests/upstream` and the code follow in the
  same change.
- `package.json` makes the harness a workspace package: the repository's `test` and `typecheck` run its
  Bun part (the native half when the library is built), never `cargo test`.
- Something new in state, history or commands goes into `session.ts` and `session.rs`, the generator and
  the planted bugs, as operations on a document do.
