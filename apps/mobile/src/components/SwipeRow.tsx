import type { SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";
import type { GestureResponderEvent } from "react-native";

import { Icon } from "@/components/Icon";
import { ROW } from "@/components/RowSurface";
import { dragTo, restsAt, startsSwipe } from "@/core/swipe";
import { useTheme } from "@/theme";

export type SwipeAction = {
  id: string;
  title: string;
  icon: SymbolViewProps["name"];
  color: string;
  onPress: () => void;
};

type Props = {
  // From the edge inwards.
  left: readonly SwipeAction[];
  right: readonly SwipeAction[];
  children: ReactNode;
};

const BUTTON = 76;

// The row that is open; another one closes it.
let closeOpen: (() => void) | null = null;

// As the system's lists: scrolling closes the row that is open.
export const closeSwipedRow = () => closeOpen?.();

// Every row of Home is one, so until a finger moves sideways it is two plain views: no recognizer, no
// buttons, no animation. That is why it asks for the touch itself and is not the gesture library's.
export function SwipeRow({ left, right, children }: Props) {
  const { colors } = useTheme();
  const [moved, setMoved] = useState<Animated.Value | null>(null);
  const drag = useRef({ x: 0, from: 0, startX: 0, startY: 0, lastX: 0, lastAt: 0, speed: 0 });
  // Also here: a quick flick is over before the row has drawn with it.
  const value = useRef<Animated.Value | null>(null);
  const close = useRef<(() => void) | null>(null);
  const room = { left: left.length * BUTTON, right: right.length * BUTTON };

  useEffect(
    () => () => {
      if (closeOpen === close.current) closeOpen = null;
    },
    [],
  );

  const settle = (to: number) => {
    if (!value.current) return;
    drag.current.x = to;
    Animated.spring(value.current, {
      toValue: to,
      velocity: drag.current.speed * 1000,
      overshootClamping: true,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (!finished || to !== 0) return;
      value.current = null;
      setMoved(null);
    });
  };

  const start = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent) => {
    Object.assign(drag.current, { startX: pageX, startY: pageY });
    // Only the start is noted: the press is the row's.
    return false;
  };
  const grant = ({ nativeEvent: { pageX, timestamp } }: GestureResponderEvent) => {
    const held = value.current ?? new Animated.Value(0);
    value.current = held;
    // From here, so the row does not jump by what it took to tell a swipe.
    Object.assign(drag.current, {
      from: drag.current.x,
      startX: pageX,
      lastX: pageX,
      lastAt: timestamp,
      speed: 0,
    });
    if (closeOpen !== close.current) closeOpen?.();
    close.current = () => {
      drag.current.speed = 0;
      settle(0);
    };
    closeOpen = close.current;
    setMoved(held);
  };
  const move = ({ nativeEvent: { pageX, timestamp } }: GestureResponderEvent) => {
    const now = drag.current;
    if (timestamp > now.lastAt) now.speed = (pageX - now.lastX) / (timestamp - now.lastAt);
    now.lastX = pageX;
    now.lastAt = timestamp;
    now.x = dragTo(now.from, pageX - now.startX, room);
    value.current?.setValue(now.x);
  };
  const release = () => settle(restsAt(drag.current.x, drag.current.speed, room));

  // Only the side that opens: the other's colour would show at the row's round corners.
  const buttons = (actions: readonly SwipeAction[], at: Animated.Value, opens: number[]) => (
    <Animated.View
      style={[
        styles.buttons,
        { opacity: at.interpolate({ inputRange: [-1, 0, 1], outputRange: opens }) },
      ]}
    >
      {actions.map(({ id, title, icon, color, onPress }) => (
        <Pressable
          key={id}
          onPress={() => {
            close.current?.();
            onPress();
          }}
          style={[styles.button, { backgroundColor: color }]}
        >
          <Icon name={icon} size={18} color={colors.onAction} most={1.4} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={[styles.label, { color: colors.onAction }]}
          >
            {title}
          </Text>
        </Pressable>
      ))}
    </Animated.View>
  );
  return (
    <View
      style={[styles.row, moved && styles.shape]}
      onStartShouldSetResponderCapture={start}
      onMoveShouldSetResponderCapture={({ nativeEvent: { pageX, pageY, touches } }) =>
        touches.length === 1 &&
        startsSwipe(pageX - drag.current.startX, pageY - drag.current.startY)
      }
      onResponderGrant={grant}
      onResponderMove={move}
      onResponderRelease={release}
      onResponderTerminate={release}
      onResponderTerminationRequest={() => false}
    >
      {moved ? (
        <View style={styles.beside}>
          {buttons(left, moved, [0, 0, 1])}
          {buttons(right.toReversed(), moved, [1, 0, 0])}
        </View>
      ) : null}
      {/* Kept as a view of its own: made one as the drag starts, it would take the row out and in. */}
      <Animated.View
        collapsable={false}
        style={moved ? { transform: [{ translateX: moved }] } : undefined}
      >
        {children}
        {moved ? (
          // Pressed while it stands open, the row closes and does not open its page.
          <Pressable style={StyleSheet.absoluteFill} onPress={() => close.current?.()} />
        ) : null}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { marginBottom: ROW.space },
  // The buttons show inside the shape the row has at rest. The row itself is rounded and opaque.
  shape: { overflow: "hidden", borderRadius: ROW.radius, borderCurve: "continuous" },
  beside: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  buttons: { flexDirection: "row" },
  button: { width: BUTTON, alignItems: "center", justifyContent: "center", gap: 2 },
  label: { fontSize: 12, fontWeight: "600" },
});
