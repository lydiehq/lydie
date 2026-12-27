import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { OverKeyboardView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useKeyboardHeight } from "@/components/use-keyboard-height";
import { useTheme } from "@/theme";

// With a hardware keyboard there is little or nothing of the one on screen to stand in for.
const LEAST = 300;

type Props = { label: string; onClose: () => void; children: ReactNode };

// Stands where the keyboard is, which stays up under it: the text keeps its caret, also one in a
// table's cell.
export function ToolsPanel({ label, onClose, children }: Props) {
  const { colors } = useTheme();
  const { height } = useKeyboardHeight();
  const safe = useSafeAreaInsets();
  return (
    <OverKeyboardView visible>
      <View accessibilityViewIsModal onAccessibilityEscape={onClose} style={styles.over}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          style={styles.outside}
        />
        <View
          accessibilityLabel={label}
          style={{
            height: Math.max(height, LEAST),
            backgroundColor: colors.surface,
            borderTopColor: colors.border,
            borderTopWidth: StyleSheet.hairlineWidth,
          }}
        >
          <ScrollView contentContainerStyle={{ paddingBottom: safe.bottom + 12 }}>
            {children}
          </ScrollView>
        </View>
      </View>
    </OverKeyboardView>
  );
}

const styles = StyleSheet.create({
  over: { flex: 1 },
  outside: { flex: 1 },
});
