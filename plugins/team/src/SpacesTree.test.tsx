import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, ChildEntry, HostBridge, LiveRow, LiveState } from "@lydie/plugin-api";
import { act, cleanup, render, screen } from "@testing-library/react";

import { SpacesTree } from "./SpacesTree.tsx";

afterEach(cleanup);

type TeamspaceRow = LiveRow<"workspace.teamspaces">;
type TeamspaceMemberRow = LiveRow<"teamspace.memberships">;

const T = "2026-12-01T00:00:00.000Z";
const ME = "me";
const NONE: never[] = [];
const SIGNED_IN = { status: "signed-in", user: { id: ME } };

const teamspace = (id: string, name: string, isDefault = false): TeamspaceRow => ({
  id,
  workspaceId: "ws",
  name,
  description: null,
  icon: null,
  visibility: "open",
  isDefault,
  createdBy: null,
  createdAt: T,
  updatedAt: T,
});

const membership = (teamspaceId: string): TeamspaceMemberRow => ({
  id: `m-${teamspaceId}`,
  workspaceId: "ws",
  teamspaceId,
  userId: ME,
  role: "member",
  createdAt: T,
});

const page = (id: string, teamspaceId: string): ChildEntry => ({
  id,
  workspaceId: "ws",
  parentId: null,
  title: id,
  sortKey: id,
  properties: {},
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
  childCount: 0,
  teamspaceId,
});

function setup(initial: { memberships: TeamspaceMemberRow[] | "loading" }) {
  const live: { name: string; params: unknown }[] = [];
  const handles = new Map<
    string,
    { state: LiveState<unknown>; listeners: Set<() => void>; handle: unknown }
  >();
  const rows: Record<string, unknown[]> = {
    "workspace.teamspaces": [teamspace("t1", "Engineering", true), teamspace("t2", "Design")],
    "doc.children": [page("Roadmap", "t1"), page("Moodboard", "t2")],
  };
  const stateOf = (name: string): LiveState<unknown> => {
    if (name !== "teamspace.memberships") {
      return { data: rows[name] ?? [], isLoading: false, error: undefined };
    }
    return initial.memberships === "loading"
      ? { data: [], isLoading: true, error: undefined }
      : { data: initial.memberships, isLoading: false, error: undefined };
  };
  const backend = {
    info: { mode: "synced", workspaceId: "ws", persistent: true },
    live: (name: string, params: unknown) => {
      const key = JSON.stringify([name, params]);
      let entry = handles.get(key);
      if (!entry) {
        live.push({ name, params });
        const created = {
          state: stateOf(name),
          listeners: new Set<() => void>(),
          handle: null as unknown,
        };
        created.handle = {
          key,
          getSnapshot: () => created.state,
          subscribe: (listener: () => void) => {
            created.listeners.add(listener);
            return () => created.listeners.delete(listener);
          },
        };
        handles.set(key, created);
        entry = created;
      }
      return entry.handle;
    },
  } as unknown as Backend;
  const host = {
    app: {
      backend,
      workspace: backend.info,
      storage: { get: () => null, set() {} },
      services: {
        account: {
          scope: { kind: "hosted", workspaceId: "ws" },
          state: {
            get: () => SIGNED_IN,
            subscribe: () => () => {},
          },
        },
      },
    },
    contributions: { list: () => NONE, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <SpacesTree />
      </HostProvider>
    </BackendProvider>,
  );
  // What sync would deliver: new rows for the user's memberships.
  const setMemberships = (data: TeamspaceMemberRow[]) =>
    act(() => {
      const entry = handles.get(
        JSON.stringify(["teamspace.memberships", { workspaceId: "ws", userId: ME }]),
      );
      if (!entry) throw new Error("memberships were not queried");
      entry.state = { data, isLoading: false, error: undefined };
      for (const listener of [...entry.listeners]) listener();
    });
  return { live, setMemberships };
}

const sections = () => screen.queryAllByRole("region").map((s) => s.getAttribute("aria-label"));

test("shows the teamspaces the user is in, and pages from the others as shared", () => {
  setup({ memberships: [membership("t1")] });
  expect(sections()).toEqual(["Engineering", "Private", "Shared with you"]);
});

test("asks for the user's memberships once, not for each teamspace's members", () => {
  const { live } = setup({ memberships: [membership("t1")] });
  expect(live.filter((q) => q.name.startsWith("teamspace."))).toEqual([
    { name: "teamspace.memberships", params: { workspaceId: "ws", userId: ME } },
  ]);
});

test("shares nothing while the memberships load", () => {
  setup({ memberships: "loading" });
  expect(sections()).toEqual(["Private"]);
});

test("follows the user joining and leaving teamspaces", () => {
  const { setMemberships } = setup({ memberships: [membership("t1")] });
  setMemberships([membership("t1"), membership("t2")]);
  expect(sections()).toEqual(["Engineering", "Design", "Private"]);
  setMemberships([membership("t2")]);
  expect(sections()).toEqual(["Design", "Private", "Shared with you"]);
});
