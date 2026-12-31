import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { readCases } from "./cases";
import { edited, Stale } from "./edits";
import { jsEngine, prosemirror, runCase } from "./engine";
import { mutants } from "./mutants";
import { clipboard, loading, working } from "./mutants-plume";
import { sharedMutants } from "./mutants-shared";
import { yjsMutants } from "./mutants-yjs";
import { packageDir } from "./package-dir";
import { withoutPaths } from "./paths";
import { loadPlume } from "./plume";

test("what is saved of an error does not say whose machine it was", () => {
  const temporary = "/var/folders/cd/2chc0000gn/T/plume-rs-36019-MCpHFM/3";
  const checkout = "/Users/maya/work/plume-rs-verify/tree";
  const stack = [
    "RangeError: Position 6 out of <p>1/2</p></li>",
    `at resolve (${temporary}/model.mjs:1044:23)`,
    `at restoreEnds (/private${temporary}/plume-yjs/positions.ts:186:5)`,
    `at judge (${checkout}/packages/plume-rs/harness/rooms.ts:9:1)`,
    `at file://${checkout}/node_modules/yjs/dist/yjs.mjs:3:4`,
    "at /home/maya/other.ts:1:2",
  ];
  expect(withoutPaths(stack.join("\n")).split("\n")).toEqual([
    stack[0]!,
    "at resolve (model.mjs:1044:23)",
    "at restoreEnds (plume-yjs/positions.ts:186:5)",
    "at judge (packages/plume-rs/harness/rooms.ts:9:1)",
    "at node_modules/yjs/dist/yjs.mjs:3:4",
    "at other.ts:1:2",
  ]);
});

test("a package's folder is found on Windows too, and one that is not there is an error", () => {
  const modules = "D:\\a\\lydie\\node_modules";
  expect(packageDir(`${modules}\\zod\\v4\\index.js`, "zod", win32)).toBe(`${modules}\\zod`);
  expect(
    packageDir(`${modules}\\@tiptap\\y-tiptap\\dist\\index.js`, "@tiptap/y-tiptap", win32),
  ).toBe(`${modules}\\@tiptap\\y-tiptap`);
  expect(() => packageDir(`${modules}\\zod\\index.js`, "yjs", win32)).toThrow("is not in");
  expect(() => packageDir("/work/index.js", "yjs")).toThrow("is not in");
});

test("a copy of Plume is gone from the disk once it is loaded", async () => {
  const left = () =>
    readdirSync(tmpdir())
      .filter((name) => name.startsWith(`plume-rs-${process.pid}-`))
      .flatMap((name) => readdirSync(join(tmpdir(), name)));
  await loadPlume([], [], {});
  const before = left();
  await loadPlume([], [], {});
  expect(left()).toEqual(before);
});

test("ProseMirror still answers the kept cases as it did", () => {
  const cases = readCases();
  expect(cases.length).toBeGreaterThan(200);
  const reference = jsEngine("prosemirror", prosemirror);
  for (const { name, case: kept } of cases) {
    const answer = runCase(reference, JSON.stringify(kept.schema), JSON.stringify(kept.input));
    expect({ name, answer: JSON.parse(answer) }).toEqual({ name, answer: kept.expected } as never);
  }
  console.log(`${cases.length} kept cases`);
});

// The gate that looks for them takes half an hour; that one's source has moved is seen here.
test("no planted bug is stale", () => {
  const source = Bun.resolveSync("yjs", join(import.meta.dir, "../../plume-yjs"));
  const yjs = readFileSync(source.replace(/yjs\.cjs$/, "yjs.mjs"), "utf8");
  const stale: string[] = [];
  let planted = 0;
  const plant = (
    name: string,
    text: () => string,
    edit: Parameters<typeof edited>[1],
    at: string,
  ) => {
    planted++;
    try {
      edited(text(), edit, at);
    } catch (error) {
      if (!(error instanceof Stale)) throw error;
      stale.push(`${name}: ${error.message}`);
    }
  };
  const inPackage = (
    name: string,
    dir: string,
    edit: { file: string; find: string; replace: string },
  ) =>
    plant(
      name,
      () => readFileSync(join(import.meta.dir, "../..", dir, edit.file), "utf8"),
      edit,
      edit.file,
    );
  for (const [name, edits] of Object.entries(mutants))
    for (const edit of edits) {
      const own = Bun.resolveSync(`prosemirror-${edit.file}`, import.meta.dir);
      plant(name, () => readFileSync(own.replace(/\.cjs$/, ".js"), "utf8"), edit, edit.file);
    }
  for (const [name, edit] of [...loading, ...clipboard, ...Object.values(working).flat()])
    inPackage(name, "plume/src", edit);
  for (const [name, edits] of sharedMutants) {
    for (const edit of edits.binding ?? []) inPackage(name, "plume-yjs/src", edit);
    for (const edit of edits.plume ?? []) inPackage(name, "plume/src", edit);
    for (const edit of edits.yjs ?? []) plant(name, () => yjs, edit, "Yjs");
  }
  for (const [name, edit] of yjsMutants) plant(name, () => yjs, edit, "Yjs");
  expect(planted).toBeGreaterThan(280);
  expect(stale).toEqual([]);
});
