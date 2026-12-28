// What the app asks of the core: one workspace, its screens, and the coming and going of the app itself.
import { serveScreen } from "@lydie/contract/screens";
import type { ScreenHost } from "@lydie/contract/screens";
import type { ImageAnswer, ImageRequest } from "@lydie/host";

import { contracts } from "../../../../scripts/screens/contracts.ts";
import { host } from "../host.ts";
import { createApp } from "./app.ts";
import type { App, Setup } from "./app.ts";
import { checkDay, openScreen } from "./screens.ts";
import { openPageText, textCalls } from "./texts.ts";

let app: App | null = null;
export const here = () => {
  if (!app) throw new Error("The app has not started");
  return app;
};

// The workspace that is open, for the measurements.
export function openedCore() {
  const state = here().coreHost.getSnapshot();
  if (state.kind !== "open") throw new Error("No workspace is open");
  return state.core;
}

type Served = { host: ScreenHost; close(): void };
const served = new Map<number, Served>();
const closeAll = () => {
  for (const each of served.values()) each.close();
  served.clear();
};

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const phoneCalls = {
  // What is open comes on `workspace`, with a number that goes up by one with each: the screens of the one
  // before are over.
  async start(setup: Setup) {
    app = createApp(setup);
    const { coreHost } = app;
    let opened = 0;
    const tell = () => {
      const state = coreHost.getSnapshot();
      if (state.kind !== "open") closeAll();
      else opened++;
      host.emit(
        "workspace",
        JSON.stringify({
          kind: state.kind,
          opened,
          hosted:
            state.kind === "open"
              ? state.core.hosted !== null
              : state.kind === "failed" && state.hosted,
          message: state.kind === "failed" ? words(state.error) : null,
        }),
      );
    };
    coreHost.subscribe(tell);
    await app.start();
  },
  async tryAgain() {
    await here().start();
  },
  async openLocalWorkspace() {
    await here().openLocalNow();
  },

  // `screen` is the app's own number for it; what it says comes on `screen <number>`, its State first.
  async openScreen({ screen, name, open }: { screen: number; name: string; open: unknown }) {
    const state = here().coreHost.getSnapshot();
    if (state.kind !== "open") throw new Error("No workspace is open");
    const contract = contracts.find((each) => each.name === name);
    if (!contract) throw new Error(`There is no screen ${name}`);
    const made = openScreen(here(), state.core, name, open);
    const post = (text: string) => host.emit(`screen ${screen}`, text);
    const serving = serveScreen(contract, made.screen as never, post);
    served.set(screen, {
      host: serving,
      close() {
        serving.close();
        made.close();
      },
    });
  },
  async tell({ screen, message }: { screen: number; message: string }) {
    served.get(screen)?.host.receive(message);
  },
  async closeScreen({ screen }: { screen: number }) {
    served.get(screen)?.close();
    served.delete(screen);
  },

  // The page on screen, or null for a screen that is none.
  async shown({ page }: { page: string | null }) {
    app?.shown(page);
  },
  // A press on what says what notifications are for.
  async turnOnNotifications() {
    await here().push?.turnOn();
  },
  async notificationTapped(data: unknown) {
    here().tapped(data);
  },

  ...textCalls,
  async openText({ text, page }: { text: number; page: string }) {
    openPageText(text, openedCore(), page, here().passages);
  },
  // Where an image of a page loads from.
  async resolveImage(request: ImageRequest): Promise<ImageAnswer> {
    const { images, hosted } = openedCore();
    try {
      return await (images?.resolve ?? hosted!.resolveImage)(request);
    } catch (error) {
      console.warn("Image", error);
      return { kind: "later" };
    }
  },

  async background() {
    await app?.background();
  },
  async foreground() {
    checkDay();
    app?.foreground();
  },
};
