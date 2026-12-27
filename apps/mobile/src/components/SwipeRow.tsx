import { SymbolView } from "expo-symbols";
import type { ComponentProps, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Swipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";

import { useTheme } from "@/theme";

export type SwipeAction = {
  id: string;
  title: string;
  icon: ComponentProps<typeof SymbolView>["name"];
  color: string;
  onPress: () => void;
};

type Props = {
  // From the edge inwards.
  left: readonly SwipeAction[];
  right: readonly SwipeAction[];
  // The buttons are drawn. Their room is there before.
  ready: boolean;
  children: ReactNode;
};

const BUTTON = 76;

// The row that is open; another one closes it.
let open: SwipeableMethods | null = null;

export function SwipeRow({ left, right, ready, children }: Props) {
  const { colors } = useTheme();
  const row = useRef<SwipeableMethods>(null);
  useEffect(() => {
    const methods = row.current;
    return () => {
      if (open === methods) open = null;
    };
  }, []);
  const buttons = (actions: readonly SwipeAction[]) => (
    <View style={[styles.buttons, { width: actions.length * BUTTON }]}>
      {ready
        ? actions.map(({ id, title, icon, color, onPress }) => (
            <Pressable
              key={id}
              onPress={() => {
                row.current?.close();
                onPress();
              }}
              style={[styles.button, { backgroundColor: color }]}
            >
              <SymbolView name={icon} size={18} tintColor={colors.onAction} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.3}
                style={[styles.label, { color: colors.onAction }]}
              >
                {title}
              </Text>
            </Pressable>
          ))
        : null}
    </View>
  );
  return (
    <Swipeable
      ref={row}
      friction={1.2}
      overshootFriction={8}
      // Further than a scroll that is not quite straight.
      dragOffsetFromLeft={18}
      dragOffsetFromRight={-18}
      // A pressed row lets through what is under it.
      childrenContainerStyle={{ backgroundColor: colors.surface }}
      onSwipeableOpenStartDrag={() => {
        if (open !== row.current) open?.close();
        open = row.current;
      }}
      renderLeftActions={() => buttons(left)}
      renderRightActions={() => buttons(right.toReversed())}
    >
      {children}
    </Swipeable>
  );
}

const styles = StyleSheet.create({
  buttons: { flexDirection: "row" },
  button: { width: BUTTON, alignItems: "center", justifyContent: "center", gap: 2 },
  label: { fontSize: 12, fontWeight: "600" },
});
