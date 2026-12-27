import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { AccessibilityInfo, Animated, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { ToastCard } from "@/components/ToastCard";
import { useKeyboardHeight } from "@/components/use-keyboard-height";
import { useReduceMotion, useScreenReader } from "@/components/use-screen-reader";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useCore, useSyncStatus } from "@/core/react";
import { toasts } from "@/core/toast";
import { EDITOR_TOOLBAR_HEIGHT } from "@/editor";

// Room for the search field and the buttons at the bottom of the lists.
const ABOVE_TOOLBAR = 60;
const ABOVE_KEYBOARD = EDITOR_TOOLBAR_HEIGHT + 12;

export function Toasts() {
  const core = useCore();
  const { shown, leaving, raised } = useSyncExternalStore(toasts.subscribe, toasts.getSnapshot);
  const reader = useScreenReader();
  useRefusals();

  useEffect(() => toasts.setReader(reader), [reader]);
  // It is about the workspace it happened in.
  useEffect(() => () => toasts.clear(), [core]);
  // The one that showed when a sheet last came up.
  const [settled, setSettled] = useState({ raised, id: 0 });
  if (settled.raised !== raised) setSettled({ raised, id: shown?.id ?? 0 });
  useEffect(() => {
    if (!shown) return;
    const { message, detail, action } = shown;
    AccessibilityInfo.announceForAccessibility([message, detail].filter(Boolean).join(". "));
    if (action?.label === "Undo") collectionProbeHooks()?.undo(action.run);
  }, [shown]);

  if (!shown && !leaving) return null;
  return (
    <Above key={raised}>
      <Place>
        {[leaving, shown].map((toast) =>
          toast ? (
            <Shown
              key={toast.id}
              toast={toast}
              leaving={toast === leaving}
              settled={toast.id === settled.id}
            />
          ) : null,
        )}
      </Place>
    </Above>
  );
}

type ShownProps = Pick<Parameters<typeof ToastCard>[0], "toast" | "leaving" | "settled">;

function Shown({ toast, leaving, settled }: ShownProps) {
  const still = useReduceMotion();
  return (
    <ToastCard
      toast={toast}
      leaving={leaving}
      settled={settled}
      still={still}
      onHold={toasts.hold}
      onRelease={toasts.release}
      onDismiss={(atOnce) => toasts.dismiss(toast.id, atOnce ? "at once" : "fade")}
      onAction={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        toasts.dismiss(toast.id);
        toast.action?.run();
      }}
    />
  );
}

// Lies on what the window has when it is mounted: with each toast, and again when a sheet comes up.
function Above({ children }: { children: ReactNode }) {
  if (Platform.OS !== "ios")
    return (
      <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        {children}
      </View>
    );
  return (
    // Not modal: a screen reader has the screen under it too.
    <FullWindowOverlay unstable_accessibilityContainerViewIsModal={false}>
      {children}
    </FullWindowOverlay>
  );
}

// Above the bar at the bottom or the keyboard, and with them as they move.
function Place({ children }: { children: ReactNode }) {
  const safe = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const bottom =
    keyboard.height > 0 ? keyboard.height + ABOVE_KEYBOARD : safe.bottom + ABOVE_TOOLBAR;
  const [lift] = useState(() => new Animated.Value(-bottom));
  const { duration } = keyboard;
  useEffect(() => {
    Animated.timing(lift, { toValue: -bottom, duration, useNativeDriver: true }).start();
  }, [lift, bottom, duration]);
  return (
    <Animated.View
      pointerEvents="box-none"
      style={[styles.place, { transform: [{ translateY: lift }] }]}
    >
      {children}
    </Animated.View>
  );
}

// The server turned down what was changed here, maybe long after.
function useRefusals() {
  const router = useRouter();
  const refused = useSyncStatus()?.rejected ?? 0;
  const before = useRef(refused);
  useEffect(() => {
    if (refused > before.current)
      toasts.show({
        message: refused === 1 ? "A change could not be saved" : "Some changes could not be saved",
        kind: "error",
        action: { label: "Show", run: () => router.push("/account") },
      });
    before.current = refused;
  }, [refused, router]);
}

const styles = StyleSheet.create({
  place: { position: "absolute", left: 16, right: 16, bottom: 0, alignItems: "center" },
});
