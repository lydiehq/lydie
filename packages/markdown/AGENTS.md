# AGENTS.md - @lydie/markdown

Lydie Markdown ⇄ ProseMirror, splice-preserving save, three-way (LCA) reconciliation, index
extraction, and the fidelity corpus. Runs headless (Node, Electron main, browser, workers).
The dialect and every mapping decision are in `SPEC.md`.

Licence: MIT.

## May depend on

Nothing internal. `scripts/check-boundaries.ts` is authoritative and runs in CI. External:
micromark/mdast-util-* (parsing), `prosemirror-model`, `yaml`.

## Rules

- No DOM or Node APIs in `src/` (tests and `scripts/` may use them).
- `html.ts` builds from the parsed document, escapes every text and attribute and limits URLs;
  keep it that way.
- Untouched bytes are never rewritten. Any change must keep `bun run test` (100% no-op identity on
  all corpora) and `bun run test:corpus` green.
- The schema is a contract with `@lydie/editor`; `src/schema.test.ts` pins it. Change both together
  and update `SPEC.md` "Schema contract".
- `fixtures/` is byte-exact test data (CRLF, BOM, tabs): `.gitattributes` disables line-ending
  conversion and `[fmt] ignorePatterns` in the root `bunfig.toml` keeps `bun fmt` out of it. Never reformat it.

## Public API (`src/index.ts`)

```ts
schema: Schema                                   // nodes/marks: SPEC.md "Schema contract"
hostedSchema: Schema                             // only from `@lydie/markdown/hosted-schema`: a hosted page's document, which is
                                                 // the web editor's schema, for surfaces without TipTap. packages/editor's
                                                 // schema.test.ts fails when the two differ in anything
parse(source): ParseResult                       // { source, doc, properties, frontmatter, body: Span, eol, fallbacks };
                                                 // shared with later parses of the same text: never mutate it
parseInPieces(source, pause): Promise<ParseResult>   // `parse` that awaits `pause` between pieces of
                                                 // about 10 ms without a JIT; `parse` and `extract` of
                                                 // the text after it find the result. Every long text
                                                 // is parsed in pieces (`parsePieces`): micromark takes
                                                 // quadratic time. Not one with a definition inside a
                                                 // directive, nor what follows a line opening `%%`
serialize(doc, properties?, { eol? }): string    // canonical Markdown for a new file
save({ original: ParseResult | string, doc, properties? }): { source, verified, parse }
                                                 // parse: of `source`, the next save's original
saveChanges({ original, doc, replacements, properties? }): { source, verified, parse, doc }
                                                 // `save` for a host that has only the changed
                                                 // top-level blocks (`{ from, to, nodes }`, Plume's
                                                 // `Session.changes()`): the same result as `save` of
                                                 // the whole edited document; `doc` is the next call's
applyChanges(doc, replacements): Node            // the edited document those make of `doc`
reparse(previous: ParseResult, source): ParseResult   // a later text of the same document, parsed
                                                 // only around the change where that is safe
reconcile({ base: ParseResult | string, disk, doc, properties? }):
  | { status: "clean", source, parse, steps: ReplaceStepJSON[], properties }
  | { status: "conflict", conflicts: TextConflict[], marked, ours }
merge3(base, ours, theirs): MergeResult          // the text merge reconcile uses
extract(source): Extracted                       // links, blocks, headings, tags, blockIds, text, properties
splitFrontmatter(source): Frontmatter | null     // the frontmatter block's offsets and its YAML as properties
rewriteLinks(source, link => newTarget | undefined): string
assignBlockId(source, blockIndex, id?): { source, id }
importDoc(docOrJson): Node                       // editor doc (TipTap schema or JSON) → this schema;
                                                 // the editor's callout folds open/closed become +/-
normalizeForMarkdown(doc): Node                  // what the doc reads back as after save
plainText(node): string
columnShares(widths): number[]                   // each column's share of its row (percent; null widths share the rest);
                                                 // also `@lydie/markdown/columns`, without the parser (the editor's import)
imageWidthOf(alias): number | null               // an image's width and alignment in the file, as Obsidian
readImageAlias(alias), writeImageAlias(options)  // writes them: the embed's alias (`![[pic.png|right|300]]`)
splitImageAlt(alt), joinImageAlt(options)        // or the end of the alt text (`![A cat|right|300](cat.png)`),
withImageWidth(alt, width | null): string        // as ImageOptions { alt, align, width }; `300x200` is read for
IMAGE_ALIGNS, ImageAlign, ImageOptions           // its width, the word before it (left, center, right: what
                                                 // Obsidian's CSS snippets read) for the alignment, null: left.
                                                 // Also `@lydie/markdown/image-size`, without the parser
renderMarkdown(markdown, options?): string       // safe HTML for share pages, connectors and exports (`html.ts`): built
                                                 // from the parsed document, every text and attribute escaped, URLs
                                                 // limited. RenderOptions: `imageSrc` (where images load from),
                                                 // `override` (a node's HTML from the caller, inserted as is),
                                                 // `inlineCode` (the text a span of inline code shows instead)
escapeHtml(text), safeUrl(url, image?)
tableColumnWidths(table): (number | null)[]      // a table's column widths (px) from its cells' `colwidth`, written
MAX_TABLE_COLUMN_WIDTH                           // `:::table{widths="160 auto"}` around the table (SPEC.md).
                                                 // Also `@lydie/markdown/table-widths`, without the parser
```

`doc` arguments accept a ProseMirror node from any schema with the Lydie names, or its JSON;
unknown attributes (e.g. UniqueID) are ignored, unknown node types throw.

## For the file bridge

- Decode files keeping the BOM (`new TextDecoder("utf-8", { ignoreBOM: true })`); offsets are
  UTF-16 indexes into that string. Do not open files that are not valid UTF-8.
- Keep the `ParseResult` of the last agreed text (LCA) per open file. Save with
  `save({ original: lcaParse, doc })` (its `parse` is the written text's, the next LCA); on a disk change call `reconcile({ base: lcaParse, disk, doc })`,
  apply `steps` in order (`tr.replace(from, to, Slice.fromJSON(schema, slice))`), write `source` if it
  differs from disk, and make it the new LCA. On `"conflict"`, show `conflicts` and keep the LCA.
- `save` throws if properties are edited while the frontmatter is invalid YAML.
- Empty paragraphs are not saved (Markdown cannot hold them).

## Tests and tools

```bash
bun --filter=@lydie/markdown run test          # unit + spec/OFM corpus + reconcile fuzz (~1.5 s)
bun --filter=@lydie/markdown run fetch-corpus  # download the Obsidian help vault into .cache/
bun --filter=@lydie/markdown run test:corpus   # help vault (fails if it was not downloaded, ~1 min)
bun scripts/fidelity-report.ts [--only=gfm] [--verbose] [--no-edits] [--vault-filter=en/]
bun scripts/sweep.ts --max 20000               # is every shape of test/shapes.ts parsed in proportional time
bun --filter=@lydie/markdown run bench         # parse/save/reconcile timings
```

## Performance notes

- `parseMdast` leaves out constructs a document cannot contain, with the same output (checked by
  `src/syntax.test.ts` against the full parser on every fixture, tricky inputs and the help vault):
  - **GFM literal autolinks:** email needs "@" or `&commat;`, www needs "www", URLs need "http";
    any `&#` keeps all of them. Without any of the three, the mdast autolink transform is skipped too.
  - **GFM tables:** need "|", or ":-"/"-:" for a one-column table.
- **No text takes the square of its length** (`linear.ts`): micromark looks ahead for a construct's end,
  or back for its start, from every place it may begin. Ours stand in for its constructs, call them
  and remember what a failed look has shown: attention, strikethrough and highlight (what a closer was
  refused by; finished spans are folded into one event), code, unclosed HTML, labels, link titles,
  footnotes, GFM autolinks, setext headings, and math in `syntax.ts`. They find micromark's by name in
  `parser.constructs`, disabled there. `linear.test.ts` compares the trees with micromark's own and
  counts the turns of the parser's loops (`test/counting.ts`), and the nightly `scripts/sweep.ts` times
  large texts, which also shows native code; a new inline construct gets its delimiter in `test/shapes.ts`.
  Images nested in images stay quadratic, in native code (mdast-util-from-markdown), and above some
  20,000 delimiters in one paragraph so does joining pieces of text (an array `splice` in micromark).
- **Definitions and pieces**: which labels are defined matters only within lines, so a long text is
  read in pieces first and the pieces that may use a label once more with all of them known.
  `reparse` and a verified save still read the whole text, in pieces, when it has any `]:`.
- Both are tried at nearly every word or line start, which is what made prose slow to parse.
- **Verifying only what changed** (`verifyRegions` in `save.ts`, LYD-440): a save parses only
  the runs of top-level blocks it changed (or whose gap it changed), each with an unchanged
  neighbour on both sides, and checks them against the edited blocks; its `parse` is the
  original's other blocks, moved, plus those runs (`rememberParse` keeps it). The reasoning is in the function's comment. It falls back to parsing the whole output
  when the output has any `]:` (link reference and footnote definitions are document-wide), when
  a run does not start and end at a line start (embeds sharing a line), or when a run reads
  differently; the fallback then decides, as before. `saveVerifiedInFull` is the old check:
  `test/fidelity.ts` (`checkSave`) asserts on every corpus edit (help vault too) and in a fuzz
  test that both agree and that the save's `parse` equals a fresh parse of its output. A test
  feeds `verifyRegions` a block that swallows its neighbour. Collab's store page (2,000 blocks
  with links, 194 KB), one edit: save 105 → 14 ms. The client's save is 54 → 3 ms.
- **A parse knows its links** (`bodyLinksOf` in `parse.ts`): the body's links are read off the
  syntax tree when a text is parsed, which is all `extract` and `rewriteLinks` need of it, so no
  tree is kept. A parse put together from another (`assemble` in `reparse.ts`: a verified save's,
  a reparse) takes the links of the blocks it keeps and of the runs it parsed. Only when a link
  is in no top-level block does `extract` parse the text again.
- **Reparsing from an earlier text** (`reparse.ts`): `reparse(previous, source)` parses only the
  blocks around the one place the texts differ, between an unchanged block on each side that
  must read as it did, and takes the rest from `previous` (the reasoning is `verifyRegions`'; any
  `]:` in either text, a change in the frontmatter or a neighbour that reads differently parses
  the whole text). `parse` and `extract` do the same on their own from the recent text that
  shares at least half with the new one: an agent's edit, a merge, a live edit indexed on the
  server. `checkSave` compares it with a fresh parse on every corpus edit and in the fuzz test.
  `doc.updateBody` of a 134 KB note whose last text was read here: 90 → 9 ms.
- **Parse cache**: the last 6 texts of 1 KB or more. A file with frontmatter (or a BOM) also
  leaves its body, `source.slice(body.from)`, which is what a document stores and the index
  extracts: the same parse, moved, made when first asked for (not when the body itself starts
  with a BOM or frontmatter; `parse.test.ts` checks it against a fresh parse). `save` keeps the
  normalised original per parsed document (a `WeakMap`), and verifies block by block, so the next
  save from the result fingerprints only the edited document. Seed document, one edit, save +
  extract: 54 → 5 ms.
- **Blocks converted once** (`normalize.ts`): `importDoc` of an editor's node and
  `normalizeForMarkdown` remember each top-level block's result by node (`WeakMap`). Documents
  share the blocks an edit left alone (the editor's with its last state, a save's parse with its
  original), so a save converts, normalises and fingerprints only what changed. That needs the
  editor's node, not its JSON (`toMarkdown(original, editor.state.doc)`); `checkSave` asserts both
  give the same text. Session of 20 saves, each with its extract: 120 → 45 ms.
- **Saving from a native editor** (`saveChanges`): an editor in another JavaScript context (the
  phone's) cannot hand over its nodes, and a document rebuilt from JSON shares nothing with the
  last one, so `save` converted, normalised and fingerprinted every block again. `applyChanges`
  builds the edited document from the last one and the replaced blocks, so every other block is
  the same node and what `save` remembers of it is used; the result is `save`'s own
  (`save-changes.test.ts` compares the two over random edits of every fixture). Seed document, 20
  saves of one edit, without a JIT (`BUN_JSC_useJIT=0`): 29 ms a save from the whole JSON, 8 ms
  from the changes, and 246 bytes of JSON instead of 413 KB. What is left walks every top-level block once (the splice's alignment
  and pieces, the normal form, assembling the parse): a save in proportion to the change alone
  would need spans relative to their block, since every span after an edit moves.
- `detectEol` searches natively and stops at once when there is no CR: its loop over every
  character was a third of a phone's save (`assemble` calls it on every save).
- **Opening in two steps** (measured, not built): without a JIT, `parse` of the seed document
  takes 414 ms; its first 6 KB (61 blocks) 13 ms, and `reparse(first, whole)` then gives the full
  parse in another 400 ms. So a first screen can be shown at once, for no less work in all. Not
  done because handing the engine the rest is not clean: the person may type meanwhile, and the
  block at the cut may read differently in the full text (a list that goes on after a blank
  line), so the second step needs the first step's blocks mapped through the edits and a rule for
  a block both changed.
- Seed document (2,000 blocks, 205 KB): parse 77 → 46 ms, first (cold) parse 102 → 67 ms. Help vault:
  parse all 13.0 → 9.0 s. `bun run bench` (package) or `bun run bench:markdown` (repository root).
