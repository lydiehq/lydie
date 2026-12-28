import { afterEach, expect, test } from "bun:test";

import type { AccountApi, AccountState, HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";

import { watchWorkspaces } from "./watch-workspaces.ts";
import type { WorkspaceList } from "./watch-workspaces.ts";

const cleanups: Array<() => void> = [];
afterEach(() => cleanups.splice(0).forEach((run) => run()));

const signedIn = (id: string) => ({ status: "signed-in", user: { id } }) as AccountState;

function account() {
  let state = signedIn("ada");
  const listeners = new Set<() => void>();
  const requests: Array<{ answer(...ids: string[]): Promise<void> }> = [];
  const api = {
    scope: { kind: "hosted", workspaceId: "w1" },
    state: {
      get: () => state,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    sync: null,
    workspaces: () => {
      const { promise, resolve } = Promise.withResolvers<HostedWorkspaceSummary[]>();
      requests.push({
        async answer(...ids) {
          resolve(ids.map((id) => ({ id }) as HostedWorkspaceSummary));
          await promise;
        },
      });
      return promise;
    },
  } as unknown as AccountApi;
  return {
    requests,
    setState(next: AccountState) {
      state = next;
      listeners.forEach((listener) => listener());
    },
    watch() {
      const seen: { ids: string[] | null } = { ids: null };
      const show = (list: WorkspaceList) => void (seen.ids = list?.map((w) => w.id) ?? null);
      cleanups.push(watchWorkspaces(api, show));
      return seen;
    },
  };
}

test("one request at startup and one per focus, however many watch and whenever they start", async () => {
  const { requests, watch } = account();
  const commands = watch();
  await requests[0]!.answer("w1", "w2");
  // Mounted after the answer came.
  const banner = watch();
  expect(requests).toHaveLength(1);
  expect(banner.ids).toEqual(["w1", "w2"]);

  window.dispatchEvent(new Event("focus"));
  expect(requests).toHaveLength(2);
  await requests[1]!.answer("w2");
  expect([commands.ids, banner.ids]).toEqual([["w2"], ["w2"]]);
});

test("another account never sees the last one's list, nor its late answer", async () => {
  const { requests, setState, watch } = account();
  const seen = watch();
  await requests[0]!.answer("adas");
  window.dispatchEvent(new Event("focus"));
  setState(signedIn("bob"));
  expect(seen.ids).toBeNull();
  await requests[1]!.answer("adas");
  expect(seen.ids).toBeNull();
  await requests[2]!.answer("bobs");
  expect(seen.ids).toEqual(["bobs"]);
});
