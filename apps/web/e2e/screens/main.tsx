// The app as a window of the desktop app is, over a store elsewhere: the world of a recording, in the test
// (world.ts). Pages are placeholders but for a screen that is part of one, since a recording is of one screen.
import { createMemoryStorage, LydieApp, startApp } from "@lydie/app";
import { createRemoteBackend } from "@lydie/app/backend";
import type { ServiceChannel } from "@lydie/platform";
import accountPlugin from "@lydie/plugin-account";
import { definePlugin, recentKey } from "@lydie/plugin-api";
import type { HostServices, TabPath, ViewProps } from "@lydie/plugin-api";
import type { AccountApi, AccountState } from "@lydie/plugin-api/hosted";
import { editorViewPlugin } from "@lydie/plugin-editor-view";
import searchPlugin from "@lydie/plugin-search";
import { settingsPlugin } from "@lydie/plugin-settings";
import threadsPlugin from "@lydie/plugin-threads";
import trashPlugin from "@lydie/plugin-trash";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "../../src/index.css";
import { createWebPlatform } from "../../src/platform.ts";
import type { Bridge, Setup } from "./world.ts";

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

const setup: Setup = await bridge.lydieSetup();

async function ask<T>(what: string, input: unknown = null): Promise<T> {
  const answer = await bridge.lydieServer(what, input);
  if (answer.ok) return answer.value as T;
  throw Object.assign(new Error(answer.message), { code: answer.code });
}

let account = setup.account as AccountState;
const told = new Set<() => void>();
bridge.lydieAccount = (next) => {
  account = next as AccountState;
  for (const listener of [...told]) listener();
};
const notHere = () => Promise.reject(new Error("Not in a recording"));
const api = {
  apiUrl: "",
  scope: { kind: "local", workspaceId: null },
  wanted: null,
  state: {
    get: () => account,
    subscribe(listener: () => void) {
      told.add(listener);
      return () => told.delete(listener);
    },
  },
  signIn: (input: unknown) => ask("answer", input),
  verifySignIn: (input: unknown) => ask("answer", input),
  signInWith: () => ask("answer"),
  signInProviders: async () => ["google", "apple"],
  signInMethods: async () => [],
  cancelSignInWith() {},
  takeProviderReturn: () => null,
  twoFactor: {
    hasPassword: async () => (await ask("confirmation")) === "password",
    enable: notHere,
    confirm: notHere,
    disable: notHere,
    backupCodes: notHere,
  },
  deleteAccount: (input: unknown) => ask("deleteAccount", input),
  workspaces: async () => [],
  localWorkspaces: () => [],
  openFolder: null,
  callContract: (id: string, input: unknown) => ask(id, input),
  call: notHere,
  handoff: null,
  sync: null,
  webUrl: (path: string) => path,
} as unknown as AccountApi;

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

const storage = createMemoryStorage();
storage.set(`plugin:shared:${recentKey(setup.workspaceId)}`, setup.opened);
const services: HostServices = { account: api };
const host = await startApp({
  backend: await createRemoteBackend(channel),
  platform: createWebPlatform(),
  plugins: [
    trashPlugin,
    searchPlugin,
    accountPlugin,
    settingsPlugin,
    ...(setup.screen === "comments" ? [editorViewPlugin, threadsPlugin] : [pages]),
  ],
  storage,
  services,
});
bridge.lydieOpen = (path) => host.app.open(path as TabPath);
bridge.lydieOverlay = (id, props) => host.app.overlays.open(id, props);
bridge.lydieRun = (command) => host.app.runCommand(command);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LydieApp host={host} />
  </StrictMode>,
);
