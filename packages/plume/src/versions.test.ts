import { expect, test } from "bun:test";
import { join } from "node:path";

const LIBRARY = /^(?:prosemirror-|yjs$|lib0$|y-protocols$|@tiptap\/y-tiptap$)/;

// The recordings, and engines in other languages, hold to what these versions do: a new one comes in
// on purpose (`bun run upstream`), never with an install.
test("the ProseMirror and Yjs libraries are pinned to exact versions", async () => {
  const loose: string[] = [];
  for (const name of ["plume", "plume-web", "plume-yjs"]) {
    const file = Bun.file(join(import.meta.dir, `../../${name}/package.json`));
    const manifest = (await file.json()) as Record<string, Record<string, string> | undefined>;
    for (const field of ["dependencies", "devDependencies"]) {
      for (const [dependency, version] of Object.entries(manifest[field] ?? {})) {
        if (LIBRARY.test(dependency) && !/^\d+\.\d+\.\d+$/.test(version))
          loose.push(`${name}: ${dependency} ${version}`);
      }
    }
  }
  expect(loose).toEqual([]);
});
