import { describe, expect, it } from "bun:test";

import type { HostServices } from "@lydie/plugin-api";
import type { AccountState } from "@lydie/plugin-api/hosted";

import { plugins, pluginsFor } from "./plugins.ts";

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
  it("leave chats out for everyone but a Lydie admin", () => {
    expect(ids({})).not.toContain("chats");
    expect(ids(withAccount({ status: "signed-out" }))).not.toContain("chats");
    expect(ids(withAccount({ status: "signed-in", user: user() }))).not.toContain("chats");
    expect(ids(withAccount({ status: "signed-in", user: user(true) }))).toContain("chats");
    expect(ids(withAccount({ status: "expired", user: user(true) }))).toContain("chats");
  });

  it("keep their order for an admin", () => {
    expect(ids(withAccount({ status: "signed-in", user: user(true) }))).toEqual(
      plugins.map((plugin) => plugin.id),
    );
  });
});
