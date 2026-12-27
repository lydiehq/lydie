// The queue of this app: what the screens and `CaptureHost` use.
import type { CapturesPorts } from "@lydie/contract/screens";

import { titleOf } from "./capture-item";
import { queueFiles, saveItem } from "./capture-native";
import { createCaptureQueue } from "./capture-queue";
import type { CaptureReport } from "./capture-queue";
import { toasts } from "./toast";

let showHeld: () => void = () => {};

// `CaptureHost` has the router.
export function onShowHeld(show: () => void) {
  showHeld = show;
}

function report({ saved, newlyHeld }: CaptureReport) {
  const [held] = newlyHeld;
  if (held) {
    const name = held.item ? `“${titleOf(held.item)}”` : "A shared item";
    toasts.show({
      message:
        newlyHeld.length > 1
          ? `${newlyHeld.length} shared items are not saved yet`
          : `${name} is not saved yet`,
      detail: held.reason,
      kind: held.kind === "refused" ? "error" : "info",
      action: { label: "Show", run: () => showHeld() },
    });
    return;
  }
  toasts.show({
    message:
      saved.length > 1 ? `Saved ${saved.length} shared items` : `Saved “${titleOf(saved[0]!)}”`,
    kind: "success",
  });
}

export const captureQueue = queueFiles
  ? createCaptureQueue({ files: queueFiles, save: saveItem, onReport: report })
  : null;

const never = () => () => {};

// The same for the screen that lists what waits (@lydie/contract/screens).
export const capturePorts: CapturesPorts["queue"] = {
  subscribe: captureQueue?.subscribe ?? never,
  getSnapshot() {
    const { busy, held } = captureQueue?.getSnapshot() ?? { busy: false, held: [] };
    return {
      busy,
      held: held.map(({ id, item, reason }) => ({
        id,
        title: item && titleOf(item),
        place: item?.destination.kind === "hosted" ? item.destination.name : null,
        reason,
      })),
    };
  },
  drain: async () => captureQueue?.drain(),
  redirect: async (id) => captureQueue?.redirect(id, { kind: "local" }),
  discard: async (id) => captureQueue?.discard(id),
};
