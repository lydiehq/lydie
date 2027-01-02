import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { SecurityPage } from "./Security.tsx";

afterEach(cleanup);

const at = "2026-11-13T04:00:00.000Z";

function show(options: { offline?: string; refuse?: boolean; methods?: string[] } = {}) {
  const calls: { id: string; input: Record<string, string> }[] = [];
  const confirms: { message: string; detail?: string; confirmLabel?: string }[] = [];
  const state = {
    status: "signed-in",
    user: { id: "u1", email: "ada@example.com", twoFactorEnabled: false },
  };
  const session = (id: string, current: boolean) => ({
    id,
    current,
    device: current ? "Chrome on macOS" : "Safari on iPhone",
    ipAddress: "203.0.113.7",
    createdAt: at,
    lastActiveAt: at,
    expiresAt: at,
  });
  const revoked = new Set<string>();
  const live = <T extends { id: string }>(rows: T[]) => rows.filter((r) => !revoked.has(r.id));
  const lists: Record<string, (ws: string) => unknown> = {
    "authSession.list": () => ({ sessions: live([session("s1", true), session("s2", false)]) }),
    "apiToken.list": (ws) => ({
      tokens: live([
        {
          id: `t-${ws}`,
          name: "Script",
          prefix: "lyd_pat_ab",
          scopes: ws === "w1" ? ["docs:read"] : ["docs:read", "docs:write"],
          lastUsedAt: null,
          expiresAt: null,
        },
      ]),
    }),
    "oauthGrant.list": (ws) => ({
      grants:
        ws === "w2"
          ? live([
              {
                id: "g1",
                client: { id: "c", name: "Clipper" },
                scopes: ["inbox:write"],
                createdAt: at,
                lastUsedAt: at,
              },
            ])
          : [],
    }),
  };
  const account = {
    state: { get: () => state, subscribe: () => () => {} },
    twoFactor: { hasPassword: async () => true },
    signInMethods: async () => options.methods ?? ["credential"],
    workspaces: async () => [
      { id: "w1", name: "Home" },
      { id: "w2", name: "Studio" },
    ],
    call: async (id: string, input: Record<string, string>) => {
      const list = lists[id];
      if (list) {
        if (options.offline && input.workspaceId === options.offline) throw new Error("offline");
        return list(input.workspaceId ?? "");
      }
      calls.push({ id, input });
      if (options.refuse) throw new Error("The server said no");
      for (const value of Object.values(input)) revoked.add(value);
      if (id === "authSession.revokeOthers") revoked.add("s2");
      return { ok: true };
    },
  };
  const info = { mode: "synced", workspaceId: "w1", persistent: true };
  const backend = { info } as unknown as Backend;
  const app = {
    backend,
    workspace: info,
    services: { account },
    confirm: async (question: (typeof confirms)[number]) => {
      confirms.push(question);
      return true;
    },
  };
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={{ app } as unknown as HostBridge}>
        <SecurityPage />
      </HostProvider>
    </BackendProvider>,
  );
  return { calls, confirms };
}

const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

test("says that the account signs in with Apple, and offers no password to change", async () => {
  show({ methods: ["apple"] });
  await screen.findByText("Using Sign in with Apple.");
  screen.getByText("You sign in with Apple, so your account there protects Lydie.");
  expect(screen.queryByRole("button", { name: "Change password…" })).toBeNull();
});

test("lists tokens and apps of every workspace, with what each may do", async () => {
  show();
  const tokens = await screen.findAllByTestId("access-token");
  expect(tokens).toHaveLength(2);
  within(tokens[0]!).getByText(/Home/);
  within(tokens[0]!).getByText(/Read only/);
  within(tokens[1]!).getByText(/Studio/);
  within(tokens[1]!).getByText(/Read and write/);
  const [clipper] = await screen.findAllByTestId("access-app");
  within(clipper!).getByText(/Studio/);
  within(clipper!).getByText(/Add to the inbox and clip collections/);
});

test("ends one token, one app or the other devices, and nothing besides", async () => {
  const { calls, confirms } = show();
  await press("Revoke Script in Studio");
  await waitFor(() => expect(screen.getAllByTestId("access-token")).toHaveLength(1));
  await press("Disconnect Clipper in Studio");
  await screen.findByText("No apps connected.");
  await press("Sign out all other devices");
  await waitFor(() => expect(screen.getAllByTestId("signed-in-device")).toHaveLength(1));
  expect(screen.getAllByTestId("access-token")).toHaveLength(1);
  expect(calls).toEqual([
    { id: "apiToken.revoke", input: { tokenId: "t-w2" } },
    { id: "oauthGrant.revoke", input: { grantId: "g1" } },
    { id: "authSession.revokeOthers", input: {} },
  ]);
  // One name for each: on the button, in the question and on its answer.
  expect(confirms.slice(0, 2)).toMatchObject([
    { message: "Revoke Script?", confirmLabel: "Revoke" },
    { message: "Disconnect Clipper?", confirmLabel: "Disconnect" },
  ]);
  expect(confirms[1]!.detail).toBe(
    "It can no longer add to your inbox or to collections that take clips.",
  );
});

test("names a workspace whose list did not load, and keeps what was not ended", async () => {
  show({ offline: "w1", refuse: true });
  expect((await screen.findAllByText(/Home did not answer/)).length).toBeGreaterThan(0);
  await press("Revoke Script in Studio");
  expect((await screen.findAllByText("The server said no")).length).toBeGreaterThan(0);
  expect(screen.getAllByTestId("access-token")).toHaveLength(1);
});

test("the keyboard goes on from the row that took the place of an ended one", async () => {
  show();
  const buttons = () => screen.getAllByRole("button", { name: /^Revoke Script/ });
  await screen.findAllByTestId("access-token");
  buttons()[0]!.focus();
  fireEvent.click(buttons()[0]!);
  await waitFor(() => expect(screen.getAllByTestId("access-token")).toHaveLength(1));
  await waitFor(() => expect(document.activeElement).toBe(buttons()[0]!));
  fireEvent.click(buttons()[0]!);
  await screen.findByText("No API tokens.");
  const section = screen.getByRole("region", { name: "API tokens" });
  await waitFor(() => expect(document.activeElement).toBe(section));
});

test("a list that did not load is not said to be empty", async () => {
  show({ offline: "w2" });
  await screen.findAllByText(/Studio did not answer/);
  expect(screen.queryByText("No apps connected.")).toBeNull();
});
