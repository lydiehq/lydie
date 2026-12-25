import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

let on = false;
let watching = false;
const listeners = new Set<() => void>();

function set(next: boolean) {
  if (next === on) return;
  on = next;
  for (const listener of [...listeners]) listener();
}

// One native listener for all the rows of a list.
function subscribe(listener: () => void) {
  if (!watching) {
    watching = true;
    AccessibilityInfo.addEventListener("screenReaderChanged", set);
    AccessibilityInfo.isScreenReaderEnabled().then(set, () => {});
  }
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useScreenReader = (): boolean => useSyncExternalStore(subscribe, () => on);
