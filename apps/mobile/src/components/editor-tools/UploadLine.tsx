import { StyleSheet, Text, View } from "react-native";

import { uploadLine } from "@/core/hosted-photos";
import { useSyncStatus } from "@/core/react";
import { useTheme } from "@/theme";

// How the files added here are getting on, over the bottom of an open page.
export function UploadLine({ bottom }: { bottom: number }) {
  const { colors } = useTheme();
  const line = uploadLine(useSyncStatus());
  if (!line) return null;
  return (
    <View pointerEvents="none" style={[styles.over, { bottom: bottom + 8 }]}>
      <Text
        style={[
          styles.line,
          {
            color: colors.secondary,
            backgroundColor: colors.elevated,
            boxShadow: colors.floating,
          },
        ]}
      >
        {line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  over: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  line: {
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 14,
    overflow: "hidden",
  },
});
