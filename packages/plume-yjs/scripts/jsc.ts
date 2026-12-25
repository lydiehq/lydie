// `bun run smoke:jsc` and `bun run bench`: the collab host as an app's engine bundle would hold it
// (one IIFE), run by macOS's `jsc` with its compilers off and with every global a bare
// JSContext lacks taken away. What the embedder must provide is what `EMBEDDER` provides.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parse } from "@lydie/markdown";

const JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc";
if (!existsSync(JSC)) {
  console.log("no jsc here (it comes with macOS): nothing run");
  process.exit(0);
}

const BARE = `for (const name of ["crypto", "TextEncoder", "TextDecoder", "atob", "btoa",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "console",
  "performance", "process", "Buffer", "window", "self", "navigator"]) {
  delete globalThis[name];
  if (typeof globalThis[name] !== "undefined") throw new Error("still there: " + name);
}
`;
// The older JavaScriptCore of iOS before 18.2.
const NO_NATIVE_BASE64 = `delete Uint8Array.fromBase64; delete Uint8Array.prototype.toBase64;\n`;
// Real random bytes, handed over as a native function would: jsc has none of its own.
const random = [...crypto.getRandomValues(new Uint8Array(16384))];
const EMBEDDER = `(() => {
  const pool = ${JSON.stringify(random)};
  let next = 0;
  globalThis.crypto = { getRandomValues(array) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let index = 0; index < bytes.length; index++) {
      if (next === pool.length) throw new Error("out of random bytes");
      bytes[index] = pool[next++];
    }
    return array;
  } };
})();
`;

// A page as data: the Markdown parser needs a DOM or Node, and no engine bundle has it.
const PAGE = `globalThis.PAGE = ${JSON.stringify(
  parse(`# Title

Some **bold** text, a [link](https://a.co) and é 😀

- one
  - two

- [ ] to do

> [!note] Callout
> inside

| A | B |
| --- | --- |
| c | d |
`).doc.toJSON(),
)};\n`;

const mode = process.argv[2] === "bench" ? "bench" : "smoke";
const dir = mkdtempSync(join(tmpdir(), "plume-yjs-"));
let failed = false;

async function run(name: string, prelude: string, argument: string) {
  const before = join(dir, "before.js");
  await Bun.write(before, BARE + PAGE + prelude);
  const result = Bun.spawnSync([JSC, "--useJIT=false", before, bundle, "--", argument]);
  const out = `${result.stdout.toString()}${result.stderr.toString()}`.trim();
  const ok = result.exitCode === 0 && out.endsWith("done");
  if (!ok) failed = true;
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name}\n${out.replace(/\n?done$/, "").replace(/^(?=.)/gm, "     ")}`,
  );
}

const built = await Bun.build({
  entrypoints: [join(import.meta.dir, "jsc-entry.ts")],
  outdir: dir,
  format: "iife",
  target: "browser",
});
if (!built.success) throw new AggregateError(built.logs, "bundling the collab host failed");
const bundle = built.outputs[0]!.path;
try {
  if (mode === "bench") {
    await run("bench", EMBEDDER, "bench");
    await run(
      "bench, without native base64 (iOS before 18.2)",
      NO_NATIVE_BASE64 + EMBEDDER,
      "bench",
    );
  } else {
    await run("two replicas exchanging edits", EMBEDDER, "exchange");
    await run("the same without native base64", NO_NATIVE_BASE64 + EMBEDDER, "exchange");
    await run("without randomness: loads, and says so at open", "", "no-random");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
