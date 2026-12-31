import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ShareDialog } from "./ShareDialog.tsx";

afterEach(cleanup);

test("Escape closes the dialog after inviting with the button (LYD-769)", async () => {
  const empty = { data: [], isLoading: false, error: undefined };
  const live = (name: string) => ({
    key: name,
    getSnapshot: () => empty,
    subscribe: () => () => {},
  });
  const invited: unknown[] = [];
  const answers: Record<string, unknown> = {
    "share.get": {
      myLevel: "full",
      grants: [],
      people: [],
      inherited: [],
      links: [],
      restricted: false,
    },
    "teamspace.list": { teamspaces: [] },
    "share.invite": { status: "invited" },
  };
  const signedOut = { status: "signed-out" };
  const account = {
    state: { get: () => signedOut, subscribe: () => () => {} },
    call: async (operation: string, input: unknown) => {
      if (operation === "share.invite") invited.push(input);
      return answers[operation];
    },
  };
  const app = {
    services: { account },
    workspace: { workspaceId: "ws" },
    notify: () => {},
    historyScope: () => "app",
  };
  let closed = 0;
  render(
    <BackendProvider backend={{ info: { workspaceId: "ws" }, live } as unknown as Backend}>
      <HostProvider host={{ app } as unknown as HostBridge}>
        <ShareDialog close={() => closed++} props={{ documentId: "doc", title: "Plan" }} />
      </HostProvider>
    </BackendProvider>,
  );
  const field = await screen.findByRole("combobox", { name: "Add people or emails" });
  fireEvent.change(field, { target: { value: "gus@example.com" } });
  const invite = screen.getByRole("button", { name: "Invite" });
  invite.focus();
  fireEvent.click(invite);
  await waitFor(() => expect(invited).toHaveLength(1));
  await waitFor(() => expect(document.activeElement).toBe(field));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await waitFor(() => expect(closed).toBe(1));
});
