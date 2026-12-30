// What several screens ask of the window, done one way.
import type { HomeEffect, TrashEffect } from "@lydie/contract/screens";

import type { AppCore } from "../plugin-core.ts";

type Of<T extends string> = Extract<HomeEffect | TrashEffect, { type: T }>;

export function showToast(
  app: Pick<AppCore, "notify">,
  { style, message, detail }: Of<"toast">,
): void {
  app.notify({ kind: style, title: message, ...(detail === null ? {} : { description: detail }) });
}

export function askFirst(
  app: Pick<AppCore, "confirm">,
  { ask, message, detail, confirm, destructive }: Of<"confirm">,
  dispatch: (answer: { type: "answer"; ask: string; yes: boolean }) => void,
): void {
  void app
    .confirm({
      message,
      ...(detail === null ? {} : { detail }),
      confirmLabel: confirm,
      ...(destructive ? { destructive } : {}),
    })
    .then((yes) => dispatch({ type: "answer", ask, yes }));
}

// The end of a switch over every Effect: a new one does not compile until it is done here, and one from a
// newer core is passed over.
export function unhandled(_: never): void {}
