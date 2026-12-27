import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge, LiveState } from "@lydie/plugin-api";
import type { LocalWorkspaceSummary } from "@lydie/plugin-api/hosted";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { WorkspaceSection } from "./WorkspaceSection.tsx";

afterEach(cleanup);

const SIGNED_OUT = { status: "signed-out" };

const folder = (id: string, current = false): LocalWorkspaceSummary => ({
  id,
  name: id.split("/").pop()!,
  kind: "folder",
  path: id,
  current,
});

function show(local: LocalWorkspaceSummary[], forget?: (id: string) => Promise<void>) {
  const info = { mode: "local", workspaceId: "w1", persistent: true };
  const empty: LiveState<unknown> = { data: [], isLoading: false, error: undefined };
  const backend = {
    info,
    live: (name: string) => ({ key: name, getSnapshot: () => empty, subscribe: () => () => {} }),
  } as unknown as Backend;
  const notes: unknown[] = [];
  const host = {
    app: {
      backend,
      workspace: info,
      notify: (note: unknown) => notes.push(note),
      overlays: { open() {}, close() {} },
      services: {
        account: {
          scope: { kind: "local", workspaceId: null },
          state: { get: () => SIGNED_OUT, subscribe: () => () => {} },
          localWorkspaces: () => local,
          openLocalWorkspace: async () => {},
          openFolder: null,
          handoff: null,
          ...(forget ? { forgetLocalWorkspace: forget } : {}),
        },
      },
    },
    contributions: { list: () => [], subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <WorkspaceSection close={() => {}} />
      </HostProvider>
    </BackendProvider>,
  );
  return notes;
}

test("a folder not open here can be taken off the list; the open one cannot", async () => {
  const forgotten: string[] = [];
  show([folder("/notes/Work", true), folder("/notes/Test")], async (id) => {
    forgotten.push(id);
  });
  expect(screen.queryByRole("button", { name: "Remove Work from the list" })).toBeNull();
  const remove = screen.getByRole("button", { name: "Remove Test from the list" });
  await act(async () => void fireEvent.click(remove));
  expect(forgotten).toEqual(["/notes/Test"]);
  expect(screen.queryByText("Test")).toBeNull();
  expect(screen.getByText("Work")).toBeTruthy();
});

test("a failure puts it back and says so", async () => {
  const notes = show([folder("/notes/Test")], async () => {
    throw new Error("disk full");
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Remove Test from the list" }));
  });
  expect(screen.getByText("Test")).toBeTruthy();
  expect(notes).toEqual([
    expect.objectContaining({ title: "Could not remove the folder from the list", kind: "error" }),
  ]);
});

test("nothing to remove where folders are not listed by the device", () => {
  show([{ id: "browser", name: "Notes", kind: "browser", current: true }]);
  expect(screen.queryByTestId("forget-folder")).toBeNull();
});
