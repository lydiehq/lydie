# plume-lydie

Lydie's blocks as a [Plume](../plume/README.md) definition: callouts and toggles, wiki links, embeds,
columns, footnotes, math and directives, with the keys, commands and Markdown shortcuts Lydie's editors
have. It is data (`src/definition.ts`); every algorithm is Plume's.

```ts
import { schema } from "@lydie/markdown";
import { Session } from "@lydie/plume";
import { lydieClipboard, lydiePreset } from "@lydie/plume-lydie";

const session = new Session({
  ...lydiePreset(schema, { mac: true, tables: "grid" }),
  ...lydieClipboard(schema),
  schema,
});
```

- `definitions/lydie.json` and `definitions/hosted.json` are the whole definitions as documents, for the
  two schemas `@lydie/markdown` has: a folder's page and a hosted page (`/hosted-schema`, the web
  editor's). `bun run definitions` writes them, a test holds them to the source, and any engine that reads
  Plume definitions can load them.
- `conformance/` has the recordings on those schemas (`lydie--*`, `hosted--*`), in the format
  `packages/plume/conformance/README.md` describes. `bun run conformance` writes them.
- `bun run demo` opens a page on http://localhost:4322; `bun demo/replay.ts` replays the recordings there.

MIT licensed.
