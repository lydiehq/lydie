import { describe, expect, it } from "bun:test";

import type { HostServices } from "@lydie/plugin-api";
import type { AccountState } from "@lydie/plugin-api/hosted";

import { plugins, pluginsFor, tryPlugins } from "./plugins.ts";

const withAccount = (state: AccountState): HostServices =>
  ({ account: { state: { get: () => state } } }) as unknown as HostServices;
const user = (admin?: boolean) => ({
  id: "u1",
  email: "a@example.com",
  name: "A",
  image: null,
  admin,
});
const ids = (services: HostServices) => pluginsFor(services).map((plugin) => plugin.id);

describe("the built-in plugins", () => {
  // The chats plugin's offer in the sidebar and its page in Settings are its own (`whenOff`):
  // not there either.
  it("leave chats, the web clipper and quick capture out for everyone but a Lydie admin", () => {
    for (const id of ["chats", "web-clipper", "quick-capture"]) {
      expect(ids({})).not.toContain(id);
      expect(ids(withAccount({ status: "signed-out" }))).not.toContain(id);
      expect(ids(withAccount({ status: "signed-in", user: user() }))).not.toContain(id);
      expect(ids(withAccount({ status: "signed-in", user: user(true) }))).toContain(id);
      expect(ids(withAccount({ status: "expired", user: user(true) }))).toContain(id);
    }
  });

  it("leave out of a template's try-out what needs an account or brings notes in", () => {
    const tried = tryPlugins.map((plugin) => plugin.id);
    for (const id of ["account", "team", "sharing", "publishing", "chats", "import-notion"]) {
      // Named as the plugin is, so a renamed one does not slip back in.
      expect(plugins.map((plugin) => plugin.id)).toContain(id);
      expect(tried).not.toContain(id);
    }
    for (const id of ["editor-view", "databases", "slash-menu", "settings"]) {
      expect(tried).toContain(id);
    }
  });

  it("keep their order for an admin", () => {
    expect(ids(withAccount({ status: "signed-in", user: user(true) }))).toEqual(
      plugins.map((plugin) => plugin.id),
    );
  });
});
