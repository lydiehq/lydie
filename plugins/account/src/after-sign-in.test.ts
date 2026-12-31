import { describe, expect, test } from "bun:test";

import type { AppApi, ToastOptions } from "@lydie/plugin-api";
import type { AccountApi, HandoffApi, HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";

import { afterSignIn, continueAfterSignIn } from "./after-sign-in.ts";

const ws = (id: string, role = "owner") => ({ id, name: id, role }) as HostedWorkspaceSummary;
const base = {
  then: null,
  canHandoff: true,
  workspaces: [ws("lydie")],
  remembered: null,
  changed: 0,
  neverAsk: false,
  moves: false,
  empty: null,
} as const;

describe("after signing in from a local window", () => {
  test("nothing changed here: straight to the cloud workspace, not a dialog", () => {
    expect(afterSignIn(base)).toEqual({ kind: "open", workspaceId: "lydie" });
    // Also when the caller wanted this workspace in the cloud: there is nothing to put there.
    expect(afterSignIn({ ...base, then: "handoff" })).toEqual({
      kind: "open",
      workspaceId: "lydie",
    });
  });

  test("opens the workspace this device used last, else one of the person's own", () => {
    const workspaces = [ws("guest-of", "guest"), ws("own"), ws("last")];
    expect(afterSignIn({ ...base, workspaces, remembered: "last" })).toEqual({
      kind: "open",
      workspaceId: "last",
    });
    expect(afterSignIn({ ...base, workspaces, remembered: "gone" })).toEqual({
      kind: "open",
      workspaceId: "own",
    });
  });

  test("pages changed here meanwhile: asks whether to move them, saying how many", () => {
    expect(afterSignIn({ ...base, changed: 2 })).toEqual({
      kind: "ask",
      cloud: base.workspaces[0],
      count: 2,
    });
    // The same question whatever asked for the sign-in, not the dialog that chooses a workspace.
    expect(afterSignIn({ ...base, changed: 2, then: "handoff" }).kind).toBe("ask");
  });

  test("told not to ask again: straight to the cloud workspace", () => {
    expect(afterSignIn({ ...base, changed: 2, neverAsk: true })).toEqual({
      kind: "open",
      workspaceId: "lydie",
    });
  });

  test("a guest cannot move pages into the workspace, so is not asked", () => {
    expect(afterSignIn({ ...base, changed: 2, workspaces: [ws("theirs", "guest")] })).toEqual({
      kind: "open",
      workspaceId: "theirs",
    });
  });

  test("a folder stays, unless the caller asked to put it in the cloud", () => {
    expect(afterSignIn({ ...base, changed: null })).toEqual({ kind: "stay" });
    expect(afterSignIn({ ...base, changed: null, then: "handoff" })).toEqual({ kind: "handoff" });
  });

  test("a new account has nothing in the cloud yet: offers what is here", () => {
    expect(afterSignIn({ ...base, workspaces: [] })).toEqual({ kind: "handoff" });
  });

  test("a new account signed in from this browser: its notes move to a new cloud workspace", () => {
    expect(afterSignIn({ ...base, moves: true, workspaces: [] })).toEqual({
      kind: "move",
      into: null,
    });
    // Whatever asked for the sign-in.
    expect(afterSignIn({ ...base, moves: true, workspaces: [], then: "handoff" }).kind).toBe(
      "move",
    );
  });

  test("an own cloud workspace with nothing in it is filled from here, asked or not", () => {
    const empty = ws("empty");
    for (const changed of [0, 3]) {
      expect(
        afterSignIn({ ...base, moves: true, workspaces: [empty], empty: "empty", changed }),
      ).toEqual({ kind: "move", into: empty });
    }
    // Not a folder's (a copy, with its own way to the cloud), not one with pages, not a guest's.
    expect(afterSignIn({ ...base, workspaces: [empty], empty: "empty" }).kind).toBe("open");
    expect(afterSignIn({ ...base, moves: true, workspaces: [empty] }).kind).toBe("open");
    const theirs = ws("theirs", "guest");
    expect(afterSignIn({ ...base, moves: true, workspaces: [theirs], empty: "theirs" }).kind).toBe(
      "open",
    );
  });

  test("a window that cannot hand off stays as it is", () => {
    expect(afterSignIn({ ...base, canHandoff: false })).toEqual({ kind: "stay" });
  });

  test("the account's workspaces could not be listed: only what was asked for", () => {
    expect(afterSignIn({ ...base, workspaces: null })).toEqual({ kind: "stay" });
    expect(afterSignIn({ ...base, workspaces: null, then: "handoff" })).toEqual({
      kind: "handoff",
    });
  });
});

// The device's side: what is asked of the account and the local workspace, and what the window
// is told to do. The sign-in dialog has closed by then, so nothing may end in silence.
function harness(over: Partial<AccountApi> & { changedSince?: () => Promise<number> } = {}) {
  const opened: Array<{ id: string; props: unknown }> = [];
  const toasts: ToastOptions[] = [];
  const calls = { workspaces: 0, changedSince: 0 };
  const store = new Map<string, unknown>();
  const app = {
    storage: {
      get: (key: string) => store.get(key),
      set: (key: string, value: unknown) => void store.set(key, value),
    },
    overlays: { open: (id: string, props?: unknown) => void opened.push({ id, props }) },
    notify: (toast: ToastOptions) => void toasts.push(toast),
    workspace: { workspaceId: "local-1" },
    backend: {
      info: { workspaceId: "local-1" },
      query: async () => [{ id: "local-1", name: "Field notes", image: null, slug: null }],
    },
  } as unknown as AppApi;
  const api = {
    scope: { kind: "local", workspaceId: "local-1" },
    localWorkspaces: () => [{ id: "local-1", name: "My notes", kind: "browser", current: true }],
    workspaces: async () => {
      calls.workspaces++;
      return [];
    },
    openScope: async () => {},
    handoff: {
      plan: async () => {
        throw new Error("not planned in these tests");
      },
      run: async () => {
        throw new Error("not run in these tests");
      },
      changedSince: (over.changedSince ??
        (async () => {
          calls.changedSince++;
          return 0;
        })) as HandoffApi["changedSince"],
      discard: async () => {},
    },
    ...over,
  } as unknown as AccountApi;
  return { app, api, opened, toasts, calls };
}

describe("continueAfterSignIn", () => {
  test("the page asked for opens in the workspace the window goes to, asked about notes or not", async () => {
    const cloud = { id: "acme", name: "Acme", role: "owner" };
    for (const changed of [0, 2]) {
      const opened: unknown[] = [];
      const h = harness({
        workspaces: async () => [cloud] as HostedWorkspaceSummary[],
        openScope: async (scope, at) => void opened.push([scope, at]),
        changedSince: async () => changed,
      });
      await continueAfterSignIn(h.app, h.api, {
        then: null,
        at: "/settings/account",
        how: "sign-in",
      });
      if (changed === 0) {
        expect(opened).toEqual([[{ kind: "hosted", workspaceId: "acme" }, "/settings/account"]]);
      } else {
        expect(h.opened).toEqual([
          {
            id: "account.handoff",
            props: {
              ask: { workspaceId: "acme", workspaceName: "Acme", count: 2 },
              at: "/settings/account",
            },
          },
        ]);
      }
    }
  });

  test("a new account moves this browser's notes at once, without listing or counting first", async () => {
    const h = harness();
    await continueAfterSignIn(h.app, h.api, { then: null, how: "sign-up" });
    expect(h.calls).toEqual({ workspaces: 0, changedSince: 0 });
    expect(h.opened).toEqual([
      {
        id: "account.handoff",
        props: { move: { workspaceId: null, workspaceName: "Field notes" } },
      },
    ]);
  });

  test("a local database that never answers does not hold up the move", async () => {
    const h = harness({ changedSince: () => new Promise<number>(() => {}) });
    await continueAfterSignIn(h.app, h.api, { then: null, how: "sign-in", waitMs: 20 });
    expect(h.opened.map((o) => o.id)).toEqual(["account.handoff"]);
  });

  test("workspaces that cannot be listed are an error with Try again, not 'Signed in'", async () => {
    const h = harness({
      workspaces: async () => {
        throw new Error("offline");
      },
    });
    await continueAfterSignIn(h.app, h.api, { then: null, how: "sign-in", waitMs: 20 });
    expect(h.opened).toEqual([]);
    expect(h.toasts).toHaveLength(1);
    expect(h.toasts[0]?.kind).toBe("error");
    expect(h.toasts[0]?.action?.label).toBe("Try again");
  });

  test("a failure after the dialog closed is a toast, and the promise does not reject", async () => {
    const h = harness();
    (h.app.overlays as { open: (id: string) => void }).open = () => {
      throw new Error("overlay failed");
    };
    await continueAfterSignIn(h.app, h.api, { then: null, how: "sign-up" });
    expect(h.toasts.map((t) => t.kind)).toEqual(["error"]);
    expect(h.toasts[0]?.description).toBe("overlay failed");
  });
});
