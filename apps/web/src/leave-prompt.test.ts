import { afterAll, beforeAll, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Collab } from "@lydie/sync";
import { createObservable } from "@lydie/sync";

import { askBeforeLosingText } from "./leave-prompt.ts";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

test("the browser asks before leaving only while text is neither stored nor sent", () => {
  const page = (unsent: boolean, isUnsafe: boolean) => ({
    connection: "connected",
    documents: { other: { unsent: false, isUnsafe: false }, page: { unsent, isUnsafe } },
  });
  const status = createObservable<object>(page(false, false));
  const off = askBeforeLosingText({ status } as unknown as Pick<Collab, "status">);
  const asks = () => !dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(asks()).toBe(false);
  status.set(page(true, false));
  expect(asks()).toBe(false);
  status.set(page(true, true));
  expect(asks()).toBe(true);
  status.set(page(true, false));
  expect(asks()).toBe(false);
  status.set(page(true, true));
  off();
  expect(asks()).toBe(false);
});
