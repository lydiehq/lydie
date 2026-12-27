import type { SymbolViewProps } from "expo-symbols";
import { useEffect } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/Icon";
import { useSettled } from "@/components/use-settled";
import { canStep, findWords } from "@/core/page-find";
import type { FindState } from "@/core/page-find";
import { useTheme } from "@/theme";

export const FIND_BAR_HEIGHT = 52;

type Props = {
  state: FindState & { kind: "open" };
  onType: (query: string) => void;
  onStep: (step: 1 | -1) => void;
  onDone: () => void;
};

// Find in the page, as the system's own bar: over the keyboard, and at the bottom without one.
export function FindBar({ state, onType, onStep, onDone }: Props) {
  const { colors } = useTheme();
  const safe = useSafeAreaInsets();
  const words = findWords(state);
  const said = useSettled(words, SAID_AFTER);
  useEffect(() => {
    if (said) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);
  const steps = canStep(state);
  return (
    <KeyboardStickyView offset={{ closed: 0, opened: safe.bottom }} style={styles.sticky}>
      <View
        accessibilityRole="search"
        style={[
          styles.bar,
          {
            paddingBottom: safe.bottom,
            backgroundColor: colors.surface,
            borderTopColor: colors.border,
          },
        ]}
      >
        <View style={[styles.field, { backgroundColor: colors.pressed }]}>
          <Icon
            name={{ ios: "magnifyingglass", android: "search" }}
            size={15}
            color={colors.secondary}
            most={1.3}
          />
          <TextInput
            accessibilityLabel="Find in page"
            placeholder="Find in page"
            placeholderTextColor={colors.secondary}
            selectionColor={colors.text}
            defaultValue={state.query}
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            maxFontSizeMultiplier={1.3}
            returnKeyType="search"
            submitBehavior="submit"
            onChangeText={onType}
            onSubmitEditing={() => {
              if (steps) onStep(1);
            }}
            style={[styles.input, { color: colors.text }]}
          />
          {words ? (
            <Text maxFontSizeMultiplier={1.3} style={[styles.count, { color: colors.secondary }]}>
              {words}
            </Text>
          ) : null}
        </View>
        <Step
          label="Previous match"
          icon={{ ios: "chevron.up", android: "keyboard_arrow_up" }}
          disabled={!steps}
          onPress={() => onStep(-1)}
        />
        <Step
          label="Next match"
          icon={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
          disabled={!steps}
          onPress={() => onStep(1)}
        />
        <Pressable
          accessibilityRole="button"
          onPress={onDone}
          style={({ pressed }) => [styles.done, pressed && styles.dimmed]}
        >
          <Text maxFontSizeMultiplier={1.3} style={[styles.doneText, { color: colors.text }]}>
            Done
          </Text>
        </Pressable>
      </View>
    </KeyboardStickyView>
  );
}

const SAID_AFTER = 600;

type StepProps = {
  label: string;
  icon: SymbolViewProps["name"];
  disabled: boolean;
  onPress: () => void;
};

function Step({ label, icon, disabled, onPress }: StepProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.step, pressed && { backgroundColor: colors.pressed }]}
    >
      <Icon
        name={icon}
        size={17}
        weight="medium"
        color={disabled ? colors.tertiary : colors.text}
        most={1.3}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sticky: { position: "absolute", bottom: 0, left: 0, right: 0 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingRight: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  field: {
    flex: 1,
    height: 36,
    marginVertical: (FIND_BAR_HEIGHT - 36) / 2,
    marginRight: 4,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderCurve: "continuous",
  },
  input: { flex: 1, fontSize: 17, paddingVertical: 0 },
  count: { fontSize: 13, fontVariant: ["tabular-nums"] },
  step: {
    width: 40,
    height: 44,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  done: { height: 44, justifyContent: "center", paddingHorizontal: 8 },
  doneText: { fontSize: 17, fontWeight: "600" },
  dimmed: { opacity: 0.5 },
});
