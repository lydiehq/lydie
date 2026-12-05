import { describe, expect, it } from "bun:test";

import { plugins, tryPlugins } from "./plugins.ts";

describe("the built-in plugins", () => {
  it("leave out of a template's try-out what needs an account or brings notes in", () => {
    const tried = tryPlugins.map((plugin) => plugin.id);
    for (const id of ["account", "team", "sharing", "publishing", "import-notion"]) {
      // Named as the plugin is, so a renamed one does not slip back in.
      expect(plugins.map((plugin) => plugin.id)).toContain(id);
      expect(tried).not.toContain(id);
    }
    for (const id of ["editor-view", "databases", "slash-menu", "settings"]) {
      expect(tried).toContain(id);
    }
  });
});
