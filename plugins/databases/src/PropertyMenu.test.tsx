import { afterEach, expect, test } from "bun:test";

import { BackendProvider, HostProvider } from "@lydie/plugin-api";
import type { Backend, HostBridge } from "@lydie/plugin-api";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  PropertyType,
} from "@lydie/plugin-api/databases";
import { cleanup, render, screen } from "@testing-library/react";

import { ViewProvider } from "./context.tsx";
import { PropertyMenu } from "./PropertyMenu.tsx";

afterEach(cleanup);

const T = "2026-11-13T00:00:00.000Z";
const NONE: never[] = [];

const view = {
  id: "v",
  name: "Table",
  type: "table",
  config: {
    filter: null,
    sorts: [],
    groupBy: null,
    subGroupBy: null,
    columns: [],
    limit: null,
    summaries: {},
    layout: {},
    extra: {},
  },
} as unknown as DatabaseView;

function offered(type: PropertyType) {
  const property: DatabaseProperty = {
    id: "p",
    workspaceId: "ws",
    databaseId: "db",
    name: "Property",
    type,
    key: "p",
    config: {},
    sortKey: "a0",
    createdAt: T,
    updatedAt: T,
    deletedAt: null,
  };
  const definition = {
    database: { id: "db", config: {} },
    properties: [property],
    views: [view],
  } as unknown as DatabaseDefinition;
  const state = { data: NONE, isLoading: false, error: undefined };
  const idle = { key: "idle", getSnapshot: () => state, subscribe: () => () => {} };
  const backend = {
    info: { mode: "local", workspaceId: "ws", userId: "local", persistent: true },
    live: () => idle,
  } as unknown as Backend;
  const host = {
    app: {
      backend,
      storage: { get: () => null, set() {} },
      historyScope: () => "default",
      activeTab: () => null,
      subscribeActiveTab: () => () => {},
    },
    contributions: { list: () => NONE, subscribe: () => () => {} },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <ViewProvider
          definition={definition}
          savedView={view}
          view={view}
          overlay={{}}
          overlayKey="overlay"
          params={{ databaseId: "db", viewId: "v" }}
          compact={false}
          fullWidth={false}
        >
          <PropertyMenu property={property} close={() => {}} />
        </ViewProvider>
      </HostProvider>
    </BackendProvider>,
  );
  const has = (name: RegExp) => screen.queryByRole("button", { name }) !== null;
  const actions = { sort: has(/Sort ascending/), group: has(/Group by this/) };
  cleanup();
  return actions;
}

test("a column's menu sorts and groups only by types that can", () => {
  expect(offered("select")).toEqual({ sort: true, group: true });
  expect(offered("formula")).toEqual({ sort: true, group: false });
  expect(offered("files")).toEqual({ sort: false, group: false });
});
