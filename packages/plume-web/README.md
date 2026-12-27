# plume-web

Runs a [Plume](../plume/README.md) preset inside `prosemirror-view`, so an app's web editor and its
native editors behave the same from one definition: the same keys, commands, Markdown shortcuts and
paste. ProseMirror's own view draws the document and takes the browser's input.

```ts
import { standardPreset, standardSchema } from "@lydie/plume";
import { createEditor } from "@lydie/plume-web";

const editor = createEditor(document.querySelector("#editor")!, {
  schema: standardSchema,
  preset: standardPreset(standardSchema),
});
editor.command("heading", { level: 1 });
```

An app with an editor of its own adds `plumePlugins(preset)` to its ProseMirror plugins instead, and
runs commands with `runCommand(view, name, args)`. What the commands ask of the app (a link to open,
a page to make) arrives at `onRequest`.

`plainViews` draws nodes that have no `toDOM`, for a first try and for tests; a real app brings its own
schema's DOM or node views.

## Tested against the engine

`bun run test` replays Plume's recordings through this package and through Plume's own session and
requires the same document, selection and toolbar after every step. `bun run test:e2e` does it in a real
browser. An app with a definition of its own replays its recordings the same way: `replaySuite` in
`@lydie/plume-web/testing/replay-suite`, `replayInBrowser` in `@lydie/plume-web/testing/e2e/replay`.

`bun run demo` opens a page on http://localhost:4321; `?pair` puts a native-like adapter beside it, both
editing one document through Yjs. MIT licensed.
