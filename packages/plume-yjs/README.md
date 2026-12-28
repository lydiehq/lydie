# plume-yjs

Collaboration for [Plume](../plume/README.md): binds a Yjs document to a Plume session, so a native
editor edits the same page, live, as a web editor on `y-prosemirror` or TipTap's Collaboration. The layout
in Yjs is theirs, by the same code.

```ts
import { standardPreset, standardSchema as schema } from "@lydie/plume";
import { collaborate } from "@lydie/plume-yjs";
import * as Y from "yjs";

const doc = new Y.Doc();
const { session, binding } = collaborate(
  { ...standardPreset(schema), schema },
  doc.getXmlFragment("default"),
);
```

Undo takes back only this person's changes, and other people's carets come as decorations.

`@lydie/plume-yjs/host` is the same for an engine in a native app's JavaScript runtime: strings in and out,
pages by number, updates as base64, while the app keeps the connection. It runs in a bare JavaScriptCore;
the embedder provides `crypto.getRandomValues` and nothing else. A page with content the schema has no place
for is read-only until it fits, and what does not fit is never deleted.

`bun run test` runs the binding against y-tiptap's own plugins on a second document; an app runs the same
suites on its definition with `@lydie/plume-yjs/testing`. `bun run smoke:jsc` runs the bundled host in macOS's
`jsc`. `AGENTS.md` has the host's whole API. MIT licensed.
