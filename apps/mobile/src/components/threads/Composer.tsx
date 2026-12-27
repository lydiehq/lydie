import type { CommentsField } from "@lydie/contract/screens";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { useTheme } from "@/theme";

type Props = {
  field: CommentsField;
  autoFocus?: boolean;
  onType: (text: string) => void;
  onSend: () => void;
};

export function Composer({ field, autoFocus = false, onType, onSend }: Props) {
  const { colors } = useTheme();
  const { label, button, text, canSend, busy } = field;
  return (
    <View style={[styles.field, { borderColor: colors.outline }]}>
      <TextInput
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={colors.secondary}
        selectionColor={colors.text}
        multiline
        autoFocus={autoFocus}
        maxLength={20_000}
        value={text}
        onChangeText={onType}
        style={[styles.input, { color: colors.text }]}
      />
      {canSend || busy ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: busy, busy }}
          disabled={busy}
          onPress={onSend}
          hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
          style={({ pressed }) => [
            styles.send,
            { backgroundColor: colors.text, opacity: pressed || busy ? 0.6 : 1 },
          ]}
        >
          <Text style={[styles.sendText, { color: colors.surface }]}>{button}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
    justifyContent: "flex-end",
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    borderCurve: "continuous",
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 6,
    gap: 8,
  },
  input: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 160,
    fontSize: 16,
    lineHeight: 21,
    minHeight: 32,
    maxHeight: 180,
    paddingTop: 5,
    paddingBottom: 5,
  },
  send: { minHeight: 32, borderRadius: 8, justifyContent: "center", paddingHorizontal: 12 },
  sendText: { fontSize: 15, fontWeight: "600" },
});
