import { describe, expect, test } from "bun:test";

import { providerMessage } from "./format.ts";

describe("messages", () => {
  test("a Google account that could not get an account says so in plain words", () => {
    expect(providerMessage("unable_to_create_user")).toContain("could not create an account");
  });
});
