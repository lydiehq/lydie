// @ts-nocheck: upstream is not written for noUncheckedIndexedAccess.

# Vendored from @tiptap/y-tiptap 3.3.2

The view-free part of TipTap's fork of y-prosemirror (`src/lib/utils` and `src/types`), copied so
the Yjs layout is exactly the web editor's. The package itself cannot be imported here: its only
entry point loads `prosemirror-view`, which a native host does not have. Licence: MIT, `LICENSE`.

Changes from upstream:

- `lib/plugins/keys.ts` keeps only `ySyncPluginKey` (the origin of the helpers' own transactions).
- `getRelativeSelection` and `restoreRelativeSelection` take a `PositionBinding`
  (`types/PositionBinding.ts`) instead of the view-bound `ProsemirrorBinding`.
- `BindingMetadata.fillEmpty`, which `createNodeFromYElement` shows an element without children with, and
  `absolutePositionToRelativePosition` takes any position in such an element for the element's own, at its start (`assoc` -1; upstream's is its end).
- `updateYFragment` and `preservePrependedTextblock` ask `BindingMetadata.writeSeam` about a line of two texts,
  which upstream joins; `fillEmpty` also gets the element.
- `findAbsolutePositionAfterStructuralChange` keeps what it found in each block: upstream looks into the same one up to four
  times at each level, four to the power of how deep the list is.
- `mergeNextYText` is never reached: `deferTextMerge` is always set (`binding.ts`).
- Files that do not type-check under `noUncheckedIndexedAccess` start with `// @ts-nocheck`.
- Formatted with `bun fmt`.

Update by copying the same files from a newer release and reapplying these changes. The
layout test in `../binding.test.ts` compares against the installed package.

## Its tests

`../../test/y-tiptap/tests` has y-tiptap's own tests, at 484adbeeb15597750cc93cf9b9c733db65a7cea4, the last commit before 3.3.2
(its source there is what the package ships). `remote-edit-selection.ts` is from 028ed96bf3c8, after it. Only their imports are
changed. They run on the phone's engine (`../y-tiptap.test.ts`) and on the web editor
(`packages/editor/src/extensions/y-tiptap.test.ts`), with every other suite.

- What does not run, and why, is in `test/y-tiptap/not-applicable.ts`. A test that is left out has to fail: the suites fail on
  one that passes, or that is not there.
- `bun scripts/y-tiptap-tests.ts` in `packages/plume` takes them again, for the version that is installed: with every update of
  the source, and then the commit above. `bun run upstream:try` takes those of a newer release along in its copy.
- `test/y-tiptap/schema-basic.ts` is prosemirror-schema-basic's one file, which they take their schemas from.
