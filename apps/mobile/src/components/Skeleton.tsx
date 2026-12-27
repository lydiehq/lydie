import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DimensionValue } from "react-native";

import { useTheme } from "@/theme";

// A wait shorter than this shows nothing: something that comes and goes at once reads as a flicker.
const LATE_MS = 150;

// The shape of a page that is taking a while: its title too, or only its text under a title that is there.
export function Skeleton({ title = false }: { title?: boolean }) {
  const { colors } = useTheme();
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LATE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!isLate) return null;
  const bar = (width: DimensionValue, height: number) => (
    <View style={{ width, height, borderRadius: 4, backgroundColor: colors.pressed }} />
  );
  return (
    <View accessible accessibilityLabel="Loading" style={styles.page}>
      {title ? <View style={styles.title}>{bar("60%", 28)}</View> : null}
      {bar("100%", 14)}
      {bar("94%", 14)}
      {bar("70%", 14)}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 12, gap: 12 },
  title: { paddingBottom: 12 },
});
