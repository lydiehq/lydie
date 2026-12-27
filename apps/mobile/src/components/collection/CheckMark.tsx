import { SymbolView } from "expo-symbols";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { useTheme } from "@/theme";

// A checkbox as it looks; what it is in takes the press and says what it is.
export function CheckMark({ on }: { on: boolean }) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const side = Math.round(20 * Math.min(Math.max(1, fontScale), 1.6));
  return (
    <View
      style={[
        styles.box,
        { width: side, height: side },
        on
          ? { backgroundColor: colors.text, borderColor: colors.text }
          : { borderColor: colors.tertiary },
      ]}
    >
      {on ? (
        <SymbolView
          name={{ ios: "checkmark", android: "check" }}
          size={Math.round(side * 0.6)}
          weight="bold"
          tintColor={colors.surface}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 5, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
});
