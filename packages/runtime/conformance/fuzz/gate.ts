// `bun conformance/fuzz/gate.ts [seed] [cases]`: plants each bug of mutants.ts in a copy of the runtime
// and says what finds it: the recordings, the fuzzer (the copy against the runtime itself) and the
// copy's own undo and redo.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { createMemoryPorts } from "../../src/memory/index.ts";
import { readRecordings, readSeed } from "../files.ts";
import { findings } from "../findings.ts";
import { memoryHost, openMemoryHost } from "../host.ts";
import type { Core } from "../play.ts";
import type { Recording } from "../recording.ts";
import { replay } from "../replay.ts";
import { workspaceSeed } from "../seeds.ts";
import { randomCase, runBoth, runUndone, signature } from "./compare.ts";
import type { Case, Failure, Run, Side } from "./compare.ts";
import { runInterleaved } from "./interleave.ts";
import { mutants } from "./mutants.ts";
import type { Edit } from "./mutants.ts";
import { mixSeed } from "./random.ts";

const SRC = join(import.meta.dir, "../../src");

// The runtime with one edit, as a module of its own.
async function planted(edit: Edit | null, dir: string, name: string): Promise<Side> {
  let applied = false;
  const built = await Bun.build({
    entrypoints: ["planted"],
    target: "bun",
    plugins: [
      {
        name: "planted",
        setup(build) {
          build.onResolve({ filter: /^planted$/ }, () => ({ path: "entry", namespace: "planted" }));
          build.onLoad({ filter: /.*/, namespace: "planted" }, () => ({
            loader: "ts",
            contents:
              `export { createRuntime } from "${SRC}/runtime.ts";` +
              `export { createSnapshotVersions } from "${SRC}/versions.ts";` +
              `export { createMemoryPorts } from "${SRC}/memory/index.ts";`,
          }));
          build.onLoad({ filter: /packages\/runtime\/src\/.*\.ts$/ }, async ({ path }) => {
            const text = await Bun.file(path).text();
            if (path !== join(SRC, edit?.file ?? "-")) return { contents: text, loader: "ts" };
            if (text.split(edit!.find).length !== 2)
              throw new Error(`${edit!.file} does not have this once: ${edit!.find}`);
            applied = true;
            return { contents: text.replace(edit!.find, () => edit!.replace), loader: "ts" };
          });
        },
      },
    ],
  });
  if (edit && !applied) throw new Error(`Nothing was changed in ${edit.file}`);
  const file = join(dir, `${name}.js`);
  writeFileSync(file, await built.outputs[0]!.text());
  const copy = (await import(file)) as Core & { createMemoryPorts: typeof createMemoryPorts };
  return {
    core: copy,
    open: (mode) => Promise.resolve(memoryHost(mode, copy.createMemoryPorts())),
  };
}

export type Found = {
  name: string;
  // Recordings that differ, and the first of them.
  recordings: number;
  first: string | null;
  // Random cases until a difference (null: none in all of them).
  fuzzer: number | null;
  undo: number | null;
  // The same for two people, one of whom undoes.
  two: number | null;
};

// `name`: a bug of mutants.ts, or null for the copy as it is.
export async function findMutant(name: string | null, seed: number, cases: number): Promise<Found> {
  const dir = mkdtempSync(join(tmpdir(), "lydie-mutants-"));
  try {
    const recordings = [...readRecordings()];
    const workspace = readSeed("workspace");
    const seedOf = (recording: Recording) => (recording.seed ? readSeed(recording.seed) : null);
    const known = findings((await workspaceSeed()).ids).flatMap((f) => f.signature ?? []);
    const isKnown = (failure: Failure) => known.some((p) => p.test(signature(failure)));
    // What fails in the runtime as it is does not count as found.
    const isBroken = (failure: Failure) => failure.kind === "broken";
    const until = async (
      limit: number,
      run: (setting: Pick<Case, "mode" | "seed">, at: number) => Promise<Run>,
    ) => {
      for (let i = 0; i < limit; i++) {
        const setting = {
          mode: i % 2 ? "hosted" : "local",
          seed: i % 4 === 3 ? null : workspace,
        } as const;
        if ((await run(setting, mixSeed(seed, i))).failure) return i + 1;
      }
      return null;
    };
    const measure = async (name: string, side: Side): Promise<Found> => {
      const failed: string[] = [];
      for (const [file, recording] of recordings) {
        const host = await side.open(recording.mode);
        if (await replay(recording, seedOf(recording), host, side.core)) failed.push(file);
      }
      return {
        name,
        recordings: failed.length,
        first: failed[0] ?? null,
        fuzzer: await until(cases, (setting, at) =>
          randomCase(
            (s, a) => runBoth({ open: openMemoryHost }, side, s, a, isBroken),
            setting,
            at,
            25,
          ),
        ),
        undo: await until(Math.min(cases, 200), (setting, at) =>
          randomCase((s, a) => runUndone(side, s, a, isKnown), setting, at, 25),
        ),
        two: await until(Math.min(cases, 400), (setting, at) =>
          randomCase((s, a) => runInterleaved(side, s, a, isKnown), setting, at, 25, 2),
        ),
      };
    };
    const edit = name === null ? null : mutants[name]!;
    return await measure(name ?? "nothing planted", await planted(edit, dir, "planted"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.env.TZ = "UTC";
  const [seed = "1", cases = "300", one] = process.argv.slice(2);
  if (one !== undefined) {
    const found = await findMutant(one || null, Number(seed), Number(cases));
    console.log(JSON.stringify(found));
    process.exit(0);
  }
  const waiting = ["", ...Object.keys(mutants)];
  const found: Found[] = [];
  const work = async () => {
    for (let name = waiting.shift(); name !== undefined; name = waiting.shift()) {
      const child = Bun.spawn([process.execPath, import.meta.path, seed, cases, name], {
        stdout: "pipe",
        stderr: "inherit",
      });
      const text = await new Response(child.stdout).text();
      if (await child.exited) throw new Error(`"${name}" could not be planted`);
      const { recordings, first, fuzzer, undo, two } = JSON.parse(text) as Found;
      if (!name && (recordings || fuzzer || undo || two))
        throw new Error(`The copy differs: ${text}`);
      if (name) found.push(JSON.parse(text) as Found);
      console.log(
        `${name || "nothing planted"}: ${recordings} recordings${first ? ` (${first})` : ""}, ` +
          `fuzzer ${fuzzer ?? "none"}, undo ${undo ?? "none"}, two people ${two ?? "none"}`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, navigator.hardwareConcurrency) }, work));
  const by = (key: "recordings" | "fuzzer" | "undo" | "two") => found.filter((f) => f[key]).length;
  console.log(
    `${found.length} planted: ${by("recordings")} found by the recordings, ` +
      `${by("fuzzer")} by the fuzzer, ${by("undo")} by undoing alone, ${by("two")} by two people`,
  );
  process.exit(found.length && found.every((f) => f.recordings) ? 0 : 1);
}
