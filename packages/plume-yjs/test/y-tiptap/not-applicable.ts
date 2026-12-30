// Which of y-tiptap's own tests do not run here, and why. A test on a list has to fail, and be there: the suites fail
// on an entry that is no longer true (upstream.ts).
export type NotApplicable = { file: string; test?: string; why: string };

const ITSELF = "mounts y-tiptap's own plugin and nothing of ours: it tries only what we install";
export const notCopied: readonly NotApplicable[] = [
  { file: "binding.ts", why: ITSELF },
  { file: "keepInvalidContent.ts", why: ITSELF },
  { file: "schemaCompatibility.ts", why: ITSELF },
  { file: "deleted-snapshot-content.ts", why: "snapshots, which neither editor shows" },
  {
    file: "yXmlFragmentToProsemirrorJSON.ts",
    why: "tries a function the copy of the source does not have",
  },
];

// From a later commit than the release, by file: what it is about is ours to do right already.
export const NEWER: Readonly<Record<string, string>> = {
  "remote-edit-selection.ts": "028ed96bf3c8",
};

// Each of these fails, in both editors: how often y-tiptap walks the page is counted, once the caret was found right.
const WALKS =
  "counts y-tiptap's own walks over the page, after the caret was found where it should be";
const each = (file: string, why: string, ...tests: string[]): NotApplicable[] =>
  tests.map((test) => ({ file, test, why }));

export const onTheWeb: readonly NotApplicable[] = each(
  "remote-edit-selection.ts",
  WALKS,
  "a collapsed caret in an edited block is checked once, not once per endpoint",
  "a caret at the start of its block stays there when another block in a repeated group changes",
);

export const onThePhone: readonly NotApplicable[] = [
  ...onTheWeb,
  ...each(
    "incremental-sync.ts",
    "follows a plugin's decorations through what a page's view is given; the phone's are in src/drawn.test.ts",
    "remote typing after local edit preserves middle highlight",
    "remote typing preserves untouched highlights",
    "remote attributes preserve other highlights",
    "remote block insertion preserves highlights",
    "remote block deletion preserves highlights",
    "remote edits replace one changed span",
    "remote undo preserves untouched highlights",
    "remote block move preserves outside highlights",
    "empty remote fragment keeps valid document",
  ),
  ...each(
    "positionMigrationCleanup.ts",
    "maps an old y-tiptap left in a page are cleared by the web editor; the phone leaves them be",
    "clears loaded migration maps without changing other data with gc=true",
    "clears loaded migration maps without changing other data with gc=false",
    "clears migrations arriving after the editor mounts and synchronizes the deletion",
    "stops cleaning after the editor is destroyed",
  ),
  ...each(
    "cache.ts",
    "the order of the marks on a text is not part of the page",
    "locally reordered overlapping marks are rebuilt",
  ),
  ...each(
    "awareness.ts",
    "looks for the caret in a page's DOM; the phone's are in test/binding-suite.ts",
    "cursor rendering preserves awareness user",
  ),
  ...each(
    "concurrent-block-start.ts",
    "pastes HTML through a page's view",
    "keeps concurrent typing in a legacy link after a paste",
  ),
];
