// The queue of this app: what the screens and `CaptureHost` use.
import { useSyncExternalStore } from "react";

import { titleOf } from "./capture-item";
import { queueFiles, saveItem } from "./capture-native";
import { createCaptureQueue } from "./capture-queue";
import type { CaptureReport, CaptureState } from "./capture-queue";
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

const NONE: CaptureState = { busy: false, held: [] };
const noSubscription = () => () => {};

export function useCaptures(): CaptureState {
  return useSyncExternalStore(
    captureQueue?.subscribe ?? noSubscription,
    captureQueue?.getSnapshot ?? (() => NONE),
  );
}
