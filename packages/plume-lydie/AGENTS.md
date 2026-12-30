# AGENTS.md - @lydie/plume-lydie

Lydie's Plume definition and what is bound to it. Stays in this repository when Plume leaves.

## May depend on

`@lydie/plume` and ProseMirror's `-model`, `-state`, `-transform`. `@lydie/markdown` (the two schemas,
the fixtures), `@lydie/plume-web` and `@lydie/plume-yjs` in tests, scripts, the demo and `native/` only: the
preset takes the schema, so `src/` does not import it.

## Rules

- `src/definition.ts` is data in the format of `packages/plume/SPEC.md`. A behaviour it cannot say is a new
  built-in in `@lydie/plume` (a new version of the format), never a function here.
- Rules, blocks and keys here are Lydie's; a fix to how one works is Plume's. Where the preset and the web
  editor differ, the preset does what the web did.
- After a change: `bun run definitions`, `bun run conformance`, `bun run coverage`, and review what changed. What
  is new in the definition needs a recording, or a reason in `test/gaps.ts`.
- The hosted schema is `@lydie/markdown/hosted-schema`'s, held to the web editor's by a test in
  `packages/editor`. Folds are "+" and "-" on Markdown's schema and "open" and "closed" there (`fold:
"editor"`); both are read in either.

## Public API (`src/index.ts`)

- `lydiePreset(schema, { mac?, tables?, fold?, blocks? })`; `lydieClipboard(schema)`: `parseHTML` and `toHTML`
  with Lydie's own nodes as `@lydie/editor` renders them; `lydieDefinition(schema, options)`: the document.
- For the web editor, which draws the blocks itself: `isToggle`, `turnInto` and its relatives, `closedEnds`,
  `headingAsLine`, `parseWikiLink`, `wikiLinkLabel`, `wikiLinkSource`, `isImageTarget`, `MAX_COLUMNS`.

## Tests

`src/definition.test.ts` replays every recording on definitions read back from their text, schema included.
`web.test.ts` and `yjs.test.ts` run plume-web's and plume-yjs's suites on this definition; `bun run test:e2e`
replays in a browser. `native/hosted.ts` is a bundle entry for the iOS proof (`packages/plume/native/ios/build.sh`).
