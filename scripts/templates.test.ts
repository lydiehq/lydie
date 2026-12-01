import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { generateTemplates } from "./templates.ts";

describe("workspace templates (LYD-502)", () => {
  it("the contract's generated templates match client/templates", async () => {
    for (const [path, text] of await generateTemplates()) {
      expect(readFileSync(path, "utf8"), `${path}: run bun client/scripts/templates.ts`).toBe(text);
    }
  }, 60_000);
});
