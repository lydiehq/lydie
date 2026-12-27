// `bun run bundle`: the engine as one plain script that sets `globalThis.Plume` (src/host.ts),
// for a JavaScript engine embedded in a native app. Written to dist/plume.js.
import { join } from "node:path";

const outdir = join(import.meta.dir, "../dist");
const built = await Bun.build({
  entrypoints: [join(import.meta.dir, "bundle-entry.ts")],
  outdir,
  naming: "plume.js",
  format: "iife",
  target: "browser",
  minify: true,
});
if (!built.success) throw new AggregateError(built.logs, "bundling the engine failed");
const file = built.outputs[0]!;
const text = await file.text();
// prosemirror-state and -history name prosemirror-view in their package.json for types only.
if (/EditorView|contenteditable/i.test(text))
  throw new Error("the bundle contains prosemirror-view");
console.log(`${file.path} ${(file.size / 1024).toFixed(0)} kB`);
