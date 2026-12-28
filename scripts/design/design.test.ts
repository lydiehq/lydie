import { expect, test } from "bun:test";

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
