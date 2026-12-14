import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog.tsx";

afterEach(cleanup);

const SIGNED_OUT = { status: "signed-out" };

test("trying again after the new workspace failed to open does not make a second one", async () => {
  const created: string[] = [];
  const opened: string[] = [];
  let openFails = 1;
  const info = { mode: "local", workspaceId: "w1", persistent: true };
  const backend = { info } as unknown as Backend;
  const host = {
    app: {
      backend,
      workspace: info,
      notify() {},
      services: {
        account: {
          scope: { kind: "local", workspaceId: null },
          state: { get: () => SIGNED_OUT, subscribe: () => () => {} },
          createWorkspace: async ({ name }: { name: string }) => {
            created.push(name);
            return { id: `ws-${created.length}`, name };
          },
          openScope: async (scope: { workspaceId: string }) => {
            if (openFails-- > 0) throw new Error("offline");
            opened.push(scope.workspaceId);
          },
        },
      },
    },
    contributions: { list: () => [], subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <CreateWorkspaceDialog close={() => {}} props={null} />
      </HostProvider>
    </BackendProvider>,
  );
  fireEvent.change(screen.getByRole("textbox", { name: /Name/ }), { target: { value: "Team" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
  });
  expect(screen.getByRole("alert").textContent).toBe("offline");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open workspace" }));
  });
  expect(created).toEqual(["Team"]);
  expect(opened).toEqual(["ws-1"]);
});
