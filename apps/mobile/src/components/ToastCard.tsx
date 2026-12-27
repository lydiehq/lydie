import type { SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { GestureResponderEvent } from "react-native";

import { Icon } from "@/components/Icon";
import { throwsAway, toastAt, wayOf } from "@/core/swipe";
import type { Way } from "@/core/swipe";
import { EXIT_MS } from "@/core/toast";
import type { Toast, ToastKind } from "@/core/toast";
import { useTheme } from "@/theme";

// How far below its place it comes from and goes to.
const RISE = 28;
const THROW_MS = 160;

const ICONS: Record<ToastKind, SymbolViewProps["name"] | null> = {
  info: null,
  success: { ios: "checkmark.circle.fill", android: "check_circle" },
  error: { ios: "exclamationmark.circle.fill", android: "error" },
};

type Props = {
  toast: Toast;
  leaving: boolean;
  // It was here already, and is only drawn anew.
  settled: boolean;
  still: boolean;
  onHold: () => void;
  onRelease: () => void;
  onAction: () => void;
  // `atOnce`: a swipe took it off the screen.
  onDismiss: (atOnce: boolean) => void;
};

export function ToastCard({
  toast,
  leaving,
  settled,
  still,
  onHold,
  onRelease,
  onAction,
  onDismiss,
}: Props) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  // 0 out, 1 in place.
  const [presence] = useState(() => new Animated.Value(settled ? 1 : 0));
  const [x] = useState(() => new Animated.Value(0));
  const [y] = useState(() => new Animated.Value(0));
  const drag = useRef<{
    startX: number;
    startY: number;
    way: Way | null;
    by: number;
    last: number;
    at: number;
    speed: number;
  } | null>(null);

  useEffect(() => {
    if (leaving || still)
      Animated.timing(presence, {
        toValue: leaving ? 0 : 1,
        duration: EXIT_MS,
        useNativeDriver: true,
      }).start();
    else
      Animated.spring(presence, {
        toValue: 1,
        stiffness: 380,
        damping: 30,
        mass: 1,
        useNativeDriver: true,
      }).start();
  }, [presence, leaving, still]);

  const start = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
    drag.current = { startX: pageX, startY: pageY, way: null, by: 0, last: 0, at: 0, speed: 0 };
    return false;
  };
  const claims = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) =>
    drag.current !== null &&
    wayOf(pageX - drag.current.startX, pageY - drag.current.startY) !== null;
  const move = ({ nativeEvent: { pageX, pageY, timestamp } }: GestureResponderEvent) => {
    const now = drag.current;
    if (!now) return;
    const [dx, dy] = [pageX - now.startX, pageY - now.startY];
    now.way = now.way ?? wayOf(dx, dy);
    if (!now.way) return;
    const raw = now.way === "x" ? dx : dy;
    if (now.at > 0 && timestamp > now.at) now.speed = (raw - now.last) / (timestamp - now.at);
    now.last = raw;
    now.at = timestamp;
    now.by = toastAt(now.way, raw);
    (now.way === "x" ? x : y).setValue(now.by);
  };
  const end = () => {
    const now = drag.current;
    drag.current = null;
    if (!now?.way) return;
    const value = now.way === "x" ? x : y;
    const side = throwsAway(now.way, now.by, now.speed);
    if (side === null) {
      Animated.spring(value, { toValue: 0, bounciness: 4, useNativeDriver: true }).start();
      onRelease();
      return;
    }
    // The time stays still meanwhile: it has only one way to go.
    Animated.parallel([
      Animated.timing(value, {
        toValue: now.way === "x" ? side * width : 160,
        duration: THROW_MS,
        useNativeDriver: true,
      }),
      Animated.timing(presence, { toValue: 0, duration: THROW_MS, useNativeDriver: true }),
    ]).start(() => onDismiss(true));
  };

  const icon = ICONS[toast.kind];
  const rise = still ? 0 : RISE;
  return (
    <Animated.View
      pointerEvents={leaving ? "none" : "auto"}
      onStartShouldSetResponderCapture={start}
      onMoveShouldSetResponderCapture={claims}
      // Between the words and the button nothing else wants the touch.
      onStartShouldSetResponder={() => true}
      onResponderMove={move}
      onResponderRelease={end}
      onResponderTerminate={end}
      onResponderTerminationRequest={() => false}
      onTouchStart={onHold}
      // After a swipe that throws it away it is not released: see `end`.
      onTouchEnd={() => {
        if (!drag.current?.way) onRelease();
      }}
      onTouchCancel={() => {
        if (!drag.current?.way) onRelease();
      }}
      style={[
        styles.card,
        {
          backgroundColor: colors.elevated,
          borderColor: colors.border,
          boxShadow: colors.floating,
          opacity: presence,
          transform: [
            { translateX: x },
            {
              translateY: Animated.add(
                y,
                presence.interpolate({ inputRange: [0, 1], outputRange: [rise, 0] }),
              ),
            },
          ],
        },
        leaving && styles.leaving,
      ]}
    >
      <View
        accessible
        accessibilityLabel={[toast.message, toast.detail].filter(Boolean).join(". ")}
        accessibilityActions={[{ name: "dismiss", label: "Dismiss" }]}
        onAccessibilityAction={() => onDismiss(false)}
        style={styles.said}
      >
        {icon ? (
          <Icon
            name={icon}
            size={20}
            color={toast.kind === "error" ? colors.danger : colors.success}
            most={1.6}
          />
        ) : null}
        <View style={styles.words}>
          <Text numberOfLines={3} style={[styles.message, { color: colors.text }]}>
            {toast.message}
          </Text>
          {toast.detail ? (
            <Text numberOfLines={5} style={[styles.detail, { color: colors.secondary }]}>
              {toast.detail}
            </Text>
          ) : null}
        </View>
      </View>
      {toast.action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={toast.action.label}
          onPress={onAction}
          style={({ pressed }) => [
            styles.action,
            { backgroundColor: pressed ? colors.rowPressed : colors.elevated },
          ]}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.8}
            style={[styles.actionText, { color: colors.text }]}
          >
            {toast.action.label}
          </Text>
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 52,
    maxWidth: 440,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    borderRadius: 16,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 16,
    paddingRight: 4,
    paddingVertical: 4,
  },
  // In the place of the one that takes over.
  leaving: { position: "absolute", bottom: 0 },
  said: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
    paddingRight: 12,
  },
  words: { flexShrink: 1, gap: 2 },
  message: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  detail: { fontSize: 14, lineHeight: 19 },
  action: {
    minHeight: 44,
    minWidth: 60,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 12,
    borderCurve: "continuous",
  },
  actionText: { fontSize: 15, fontWeight: "600" },
});
