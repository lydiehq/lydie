import { expect, it } from "bun:test";

import { BUILT_IN_AGENTS } from "./agents.ts";

it("starts every npx adapter at an exact version, never the newest published", () => {
  const viaNpx = BUILT_IN_AGENTS.filter((agent) => agent.command === "npx");
  expect(viaNpx.map((agent) => agent.id)).toEqual(["claude-code", "codex", "gemini"]);
  for (const agent of viaNpx) {
    const packages = agent.args.filter((arg) => !arg.startsWith("-"));
    expect(packages[0], agent.id).toMatch(/^(@[a-z0-9-]+\/)?[a-z0-9-]+@\d+\.\d+\.\d+$/);
  }
});
