// The app as a window of the desktop app is, over a store elsewhere: the world of a recording, in the test
// (world.ts). Its pages are placeholders, since a recording is of one screen.
import { createMemoryStorage, LydieApp, startApp } from "@lydie/app";
import { createRemoteBackend } from "@lydie/app/backend";
import type { ServiceChannel } from "@lydie/platform";
import { definePlugin } from "@lydie/plugin-api";
import type { TabPath, ViewProps } from "@lydie/plugin-api";
import trashPlugin from "@lydie/plugin-trash";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../../src/index.css";
import { createWebPlatform } from "../../src/platform.ts";
import type { Bridge } from "./world.ts";

const bridge = window as unknown as Bridge;
const listeners = new Map<number, (event: unknown) => void>();
let last = 0;
bridge.lydieEvent = (id, event) => listeners.get(id)?.(event);

const channel: ServiceChannel = {
  request: (service, method, input) => bridge.lydieRequest(service, method, input ?? null),
  subscribe(service, stream, params, listener) {
    const id = ++last;
    listeners.set(id, listener);
    void bridge.lydieSubscribe(id, service, stream, params ?? null);
    return () => {
      listeners.delete(id);
      void bridge.lydieUnsubscribe(id);
    };
  },
};

const pages = definePlugin({
  id: "pages",
  name: "Pages",
  activate(ctx) {
    ctx.views.register({
      path: "/d/:id",
      title: "A page",
      component: ({ tab }: ViewProps) => <p data-testid="page">{tab.path}</p>,
    });
  },
});

const host = await startApp({
  backend: await createRemoteBackend(channel),
  platform: createWebPlatform(),
  plugins: [trashPlugin, pages],
  storage: createMemoryStorage(),
});
bridge.lydieOpen = (path) => host.app.open(path as TabPath);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LydieApp host={host} />
  </StrictMode>,
);
