import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { DimensionValue } from "react-native";

import { useTheme } from "@/theme";

// As the page's Skeleton: a shorter wait shows nothing, or it would flicker.
const LATE_MS = 150;

// What stands where a view will be, in that view's own sizes, once it takes a while.
export function Waiting({ children }: { children: ReactNode }) {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!isLate) return null;
  return (
    <View accessible accessibilityLabel="Loading" pointerEvents="none">
      {children}
    </View>
  );
}

type BarProps = { width: DimensionValue; height?: number };

export function WaitingBar({ width, height = 12 }: BarProps) {
  const { colors } = useTheme();
  return <View style={[styles.bar, { width, height, backgroundColor: colors.pressed }]} />;
}

export function WaitingGroup({ height, inset = 20 }: { height: number; inset?: number }) {
  return (
    <View style={{ height, justifyContent: "center", paddingLeft: inset }}>
      <WaitingBar width={88} height={18} />
    </View>
  );
}

const styles = StyleSheet.create({ bar: { borderRadius: 4 } });
