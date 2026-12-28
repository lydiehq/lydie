import { expect, test } from "bun:test";
import { join } from "node:path";

import { tokensSwift, written } from "./build.ts";
import tokens from "./tokens.json";

const css = (name: string) =>
  Bun.file(join(import.meta.dir, `../../../packages/ui/src/styles/${name}.css`)).text();

test("the Swift is what the tokens say: run `bun design/build.ts`", async () => {
  expect(await written()).toBe(tokensSwift());
});

test("the grounds and the ink of the dark theme are the web's", async () => {
  const dark = await css("dark");
  const of = (name: string) => new RegExp(`--color-${name}: (#[0-9a-f]{6});`).exec(dark)?.[1];
  const { surface, elevated, text } = tokens.ink;
  expect([surface[1], elevated[1], text[1]]).toEqual([
    of("surface"),
    of("elevated"),
    of("gray-950"),
  ]);
});
