import { expect, test } from "bun:test";

import covers from "../../apps/ios/design/page-cover-fills.json";
import tokens from "../../apps/ios/design/tokens.json";
import {
  COVER_COLORS,
  COVER_GRADIENTS,
} from "../../packages/contract/src/screens/page-head/cover.ts";
import { DOODLE_COLORS } from "../../packages/ui/src/identity/doodles.ts";
import { designFiles, pathOf } from "./outputs.ts";

test("every native app has the web's page icons and covers as they are now (else: bun run design)", async () => {
  const stale: string[] = [];
  // The formatter lays JSON out its own way.
  const said = (file: string, bytes: Uint8Array) =>
    file.endsWith(".json")
      ? JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)))
      : Buffer.from(bytes).toString("base64");
  for (const [file, bytes] of Object.entries(await designFiles())) {
    const kept = Bun.file(pathOf(file));
    if (!(await kept.exists()) || said(file, await kept.bytes()) !== said(file, bytes))
      stale.push(file);
  }
  expect(stale).toEqual([]);
});

test("the covers are those a contract can name, and the icons' colours the web's", () => {
  expect(COVER_COLORS).toEqual(Object.keys(covers.colors));
  expect(COVER_GRADIENTS).toEqual(Object.keys(covers.gradients));
  // By another implementation: Tailwind's own hex for orange-500, and a gray.
  expect(covers.colors).toMatchObject({ orange: "#ff6900", gray: "#737373" });
  expect(Object.keys(tokens.icons).sort()).toEqual(Object.keys(DOODLE_COLORS).sort());
});
