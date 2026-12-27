import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

// A setting of the system as a hook, with one native listener for all who read it.
function createSetting(
  event: "screenReaderChanged" | "reduceMotionChanged",
  read: () => Promise<boolean>,
) {
  let on = false;
  let watching = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (next === on) return;
    on = next;
    for (const listener of [...listeners]) listener();
  };
  const get = () => on;
  const subscribe = (listener: () => void) => {
    if (!watching) {
      watching = true;
      AccessibilityInfo.addEventListener(event, set);
      read().then(set, () => {});
    }
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return { get, subscribe };
}

const reader = createSetting("screenReaderChanged", () =>
  AccessibilityInfo.isScreenReaderEnabled(),
);
const motion = createSetting("reduceMotionChanged", () =>
  AccessibilityInfo.isReduceMotionEnabled(),
);

export const useScreenReader = (): boolean => useSyncExternalStore(reader.subscribe, reader.get);
export const useReduceMotion = (): boolean => useSyncExternalStore(motion.subscribe, motion.get);
