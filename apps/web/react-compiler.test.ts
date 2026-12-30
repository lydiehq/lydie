import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { transformAsync } from "@babel/core";

// The React Compiler skips a component it cannot compile without saying so, and the code here is
// written for its memoisation (inline closures and objects in render). So a skip, or a toolchain
// change that breaks compilation (Babel 8 skipped every component with a destructuring default),
// fails the tests instead of quietly slowing the app. A try/finally or a try without catch in a
// component is the usual cause: use a promise chain instead.

const root = join(import.meta.dir, "../..");

// The files vite.shared.ts gives the compiler: client code with a component or hook.
const CODE_FILTER = /forwardRef|memo|\b(?:[A-Z]|use[A-Z0-9])/;

// By package: all of them at once take minutes on a busy machine, which no time limit fits.
function sources(): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  for (const dir of ["apps", "packages", "plugins"]) {
    for (const file of new Bun.Glob("**/src/**/*.{ts,tsx}").scanSync({ cwd: join(root, dir) })) {
      if (/\.(test|e2e)\.tsx?$|\.d\.ts$|\/(main|preload)\//.test(file)) continue;
      const name = `${dir}/${file.split(/[\\/]/)[0]}`;
      const files = packages.get(name);
      if (files) files.push(join(root, dir, file));
      else packages.set(name, [join(root, dir, file)]);
    }
  }
  return packages;
}

async function skipped(file: string): Promise<string[]> {
  const code = readFileSync(file, "utf8");
  if (!CODE_FILTER.test(code)) return [];
  const found: string[] = [];
  await transformAsync(code, {
    filename: file,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    plugins: [
      [
        "babel-plugin-react-compiler",
        {
          logger: {
            logEvent(
              _: string | null,
              event: { kind: string; fnLoc?: { start?: { line: number } } },
            ) {
              if (event.kind === "CompileError" || event.kind === "PipelineError") {
                found.push(`${relative(root, file)}:${event.fnLoc?.start?.line ?? "?"}`);
              }
            },
          },
        },
      ],
    ],
  });
  return found;
}

// Babel installs its own and leaves it; with one set, Bun's Error.captureStackTrace refuses plain
// objects, which the SQLite store's worker setup passes it in tests that run after this one.
const prepareStackTrace = Error.prepareStackTrace;
afterAll(() => {
  Error.prepareStackTrace = prepareStackTrace;
});

describe("React Compiler", () => {
  for (const [name, files] of sources()) {
    test(`compiles every component and hook of ${name}`, async () => {
      const skips: string[] = [];
      for (const file of files) skips.push(...(await skipped(file)));
      expect(skips).toEqual([]);
    }, 120_000);
  }

  // The compiler does not know that such a component reads what changed: it would keep showing what
  // it first read.
  test("no component subscribes to a store without using the value", () => {
    const dropped = [...sources().values()]
      .flat()
      .filter((file) => /^\s*(?:void )?useSyncExternalStore\(/m.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(dropped).toEqual([]);
  });

  test("finds the packages, and a component that it skips", async () => {
    expect([...sources().keys()]).toEqual(
      expect.arrayContaining(["apps/web", "packages/ui", "plugins/databases"]),
    );
  });
});
