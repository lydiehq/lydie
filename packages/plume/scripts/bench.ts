// `bun run bench`: the engine's budgets on a 5,000-block document, in Bun and, where macOS
// has it, in JavaScriptCore with its compilers off. That is the closest thing on a laptop
// to Hermes on a phone, which has no JIT either; the real number comes from a device.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { run } from "./bench-run";

const JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc";

console.log("Bun");
run();

if (existsSync(JSC)) {
  const dir = mkdtempSync(join(tmpdir(), "plume-bench-"));
  try {
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, "bench-entry.ts")],
      outdir: dir,
      format: "iife",
      target: "browser",
    });
    if (!built.success) throw new AggregateError(built.logs, "bundling the benchmark failed");
    const file = built.outputs[0]!.path;
    for (const [name, flags] of [
      ["JavaScriptCore", []],
      ["JavaScriptCore, no JIT", ["--useJIT=false"]],
    ] as const) {
      console.log(`\n${name}`);
      const result = Bun.spawnSync([JSC, ...flags, file]);
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
