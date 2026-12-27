import type { SymbolViewProps } from "expo-symbols";
import { Pressable, StyleSheet, View } from "react-native";

import { Icon } from "@/components/Icon";
import { EDITOR_TOOLBAR_HEIGHT, EditorToolbar } from "@/editor";
import type { EditorCommand, EditorFormatState } from "@/editor";
import { useTheme } from "@/theme";

type Props = {
  state: EditorFormatState;
  onCommand: (command: EditorCommand) => void;
  // Without them the editor has only the formatting.
  onInsert?: () => void;
  onBlock?: () => void;
};

// The bar over the keyboard: what to add and what to do with the block, then the formatting.
export function EditorBar({ state, onCommand, onInsert, onBlock }: Props) {
  const { colors } = useTheme();
  return (
    <View style={styles.bar}>
      {onInsert && onBlock ? (
        <View
          style={[styles.lead, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
        >
          <LeadButton label="Insert" icon={{ ios: "plus", android: "add" }} onPress={onInsert} />
          <LeadButton
            label="Block actions"
            icon={{ ios: "ellipsis", android: "more_horiz" }}
            onPress={onBlock}
          />
        </View>
      ) : null}
      <View style={styles.formatting}>
        <EditorToolbar state={state} onCommand={onCommand} />
      </View>
    </View>
  );
}

type LeadProps = { label: string; icon: SymbolViewProps["name"]; onPress: () => void };

function LeadButton({ label, icon, onPress }: LeadProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && { backgroundColor: colors.pressed }]}
    >
      <Icon name={icon} size={20} color={colors.text} most={1.2} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row" },
  lead: {
    height: EDITOR_TOOLBAR_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  formatting: { flex: 1 },
  button: {
    width: 40,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
});
