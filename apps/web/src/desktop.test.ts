import { expect, test } from "bun:test";

import type { Backend } from "@lydie/plugin-api";
import type { AccountApi } from "@lydie/plugin-api/hosted";
import { createObservable } from "@lydie/sync";

import { sayUnsentText } from "./desktop.ts";

test("a desktop window says syncing while a page's text is not sent, though main has synced", async () => {
  const hasUnsentText = createObservable(false);
  const status = { get: () => ({ sync: "synced" }), subscribe: () => () => {} };
  const sync = { details: createObservable({ state: "synced" }), retry: () => {} };
  const { backend, account } = await sayUnsentText(
    { status } as unknown as Backend,
    { sync } as unknown as AccountApi,
    { hasUnsentText },
  );
  const said = () => [backend.status.get().sync, account.sync!.details.get().state];
  let told = 0;
  backend.status.subscribe(() => told++);
  account.sync!.details.subscribe(() => told++);
  expect(said()).toEqual(["synced", "synced"]);
  hasUnsentText.set(true);
  expect(said()).toEqual(["syncing", "syncing"]);
  expect(told).toBe(2);
  hasUnsentText.set(false);
  expect(said()).toEqual(["synced", "synced"]);
});
