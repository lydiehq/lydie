import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { AgentsPage } from "./Agents.tsx";

afterEach(cleanup);

const WS = "w1";

function show(options: { admin?: boolean; grants?: { name: string; scopes: string[] }[] } = {}) {
  const calls: { id: string; input: unknown }[] = [];
  const confirms: { detail?: string }[] = [];
  const state = {
    status: "signed-in",
    user: { id: "u1", email: "maya@example.com", name: "Maya", image: null, admin: options.admin },
  };
  const grants = (options.grants ?? []).map(({ name, scopes }) => ({
    id: name,
    workspaceId: WS,
    client: { id: name, name },
    scopes,
    createdAt: "2026-11-13T04:00:00.000Z",
    lastUsedAt: null,
  }));
  const account = {
    apiUrl: "https://api.example.com",
    scope: { kind: "hosted", workspaceId: WS },
    state: { get: () => state, subscribe: () => () => {} },
    call: async (id: string, input: unknown) => {
      calls.push({ id, input });
      if (id === "apiToken.list") return { tokens: [] };
      if (id === "oauthGrant.list") return { grants };
      if (id === "apiToken.create") return { secret: "made-up-secret" };
      throw new Error("not found");
    },
  };
  const info = { mode: "synced", workspaceId: WS, persistent: true };
  const backend = { info } as unknown as Backend;
  const host = {
    app: {
      backend,
      workspace: info,
      services: { account },
      confirm: async (question: { detail?: string }) => {
        confirms.push(question);
        return false;
      },
    },
    contributions: { list: () => [], subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <AgentsPage />
      </HostProvider>
    </BackendProvider>,
  );
  return { calls, confirms };
}

async function createInboxToken() {
  fireEvent.change(await screen.findByRole("textbox", { name: "New token" }), {
    target: { value: "Clips" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Access/ }));
  fireEvent.click(
    await screen.findByRole("option", { name: "Add to the inbox and clip collections" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Create token" }));
  await screen.findByRole("button", { name: "Copy API token" });
}

test("anyone can make an inbox-only token; only a Lydie admin sees a clipper key", async () => {
  const { calls } = show();
  await createInboxToken();
  expect(calls.find((c) => c.id === "apiToken.create")?.input).toMatchObject({
    scopes: ["inbox:write"],
  });
  expect(screen.queryByRole("button", { name: "Copy clipper key" })).toBeNull();
  cleanup();

  show({ admin: true });
  await createInboxToken();
  expect(screen.getByRole("button", { name: "Copy clipper key" })).toBeDefined();
});

test("disconnecting an app says what it could do", async () => {
  const { confirms } = show({
    grants: [
      { name: "Clipper", scopes: ["inbox:write"] },
      { name: "Reader", scopes: ["docs:read"] },
      { name: "Claude", scopes: ["docs:read", "docs:write"] },
    ],
  });
  for (const name of ["Clipper", "Reader", "Claude"]) {
    fireEvent.click(await screen.findByRole("button", { name: `Disconnect ${name}` }));
  }
  await waitFor(() => expect(confirms).toHaveLength(3));
  expect(confirms.map((c) => c.detail)).toEqual([
    "It can no longer add to your inbox or to collections that take clips.",
    "It can no longer read your pages.",
    "It can no longer read or change your pages.",
  ]);
});
