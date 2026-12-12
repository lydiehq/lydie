import { SymbolView } from "expo-symbols";
import type { SymbolViewProps } from "expo-symbols";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "@/theme";

import type { EditorCommand, EditorFormatState } from "./protocol";

export const EDITOR_TOOLBAR_HEIGHT = 44;

type Item = {
  command: EditorCommand;
  label: string;
  icon: SymbolViewProps["name"];
  isActive?: (state: EditorFormatState) => boolean;
  isDisabled?: (state: EditorFormatState) => boolean;
};

const mark = (command: EditorCommand, label: string, icon: SymbolViewProps["name"]): Item => ({
  command,
  label,
  icon,
  isActive: (state) => state.marks.includes(command),
});

const block = (command: EditorCommand, label: string, icon: SymbolViewProps["name"]): Item => ({
  command,
  label,
  icon,
  isActive: (state) => state.block === command,
});

const GROUPS: Item[][] = [
  [
    {
      command: "undo",
      label: "Undo",
      icon: { ios: "arrow.uturn.backward", android: "undo" },
      isDisabled: (state) => !state.canUndo,
    },
    {
      command: "redo",
      label: "Redo",
      icon: { ios: "arrow.uturn.forward", android: "redo" },
      isDisabled: (state) => !state.canRedo,
    },
  ],
  [
    mark("bold", "Bold", { ios: "bold", android: "format_bold" }),
    mark("italic", "Italic", { ios: "italic", android: "format_italic" }),
    mark("strike", "Strikethrough", { ios: "strikethrough", android: "strikethrough_s" }),
  ],
  [
    block("heading1", "Heading 1", { ios: "1.square", android: "format_h1" }),
    block("heading2", "Heading 2", { ios: "2.square", android: "format_h2" }),
    block("bulletList", "Bulleted list", {
      ios: "list.bullet",
      android: "format_list_bulleted",
    }),
    block("orderedList", "Numbered list", {
      ios: "list.number",
      android: "format_list_numbered",
    }),
    block("taskList", "To-do list", { ios: "checklist", android: "checklist" }),
  ],
  [
    {
      command: "outdent",
      label: "Outdent",
      icon: { ios: "decrease.indent", android: "format_indent_decrease" },
      isDisabled: (state) => !state.canOutdent,
    },
    {
      command: "indent",
      label: "Indent",
      icon: { ios: "increase.indent", android: "format_indent_increase" },
      isDisabled: (state) => !state.canIndent,
    },
  ],
];

const HIDE: Item = {
  command: "blur",
  label: "Hide keyboard",
  icon: { ios: "keyboard.chevron.compact.down", android: "keyboard_hide" },
};

type Props = {
  state: EditorFormatState;
  onCommand: (command: EditorCommand) => void;
};

// Formatting for the editor, above the keyboard. Pressing it leaves the caret and the keyboard where
// they are.
export function EditorToolbar({ state, onCommand }: Props) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="toolbar"
      style={[styles.bar, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.items}
      >
        {GROUPS.map((group, index) => (
          <View key={group[0]!.command} style={styles.items}>
            {index > 0 && <View style={[styles.divider, { backgroundColor: colors.border }]} />}
            {group.map((item) => (
              <ToolbarButton key={item.command} item={item} state={state} onCommand={onCommand} />
            ))}
          </View>
        ))}
      </ScrollView>
      <ToolbarButton item={HIDE} state={state} onCommand={onCommand} />
    </View>
  );
}

function ToolbarButton({ item, state, onCommand }: Props & { item: Item }) {
  const { colors } = useTheme();
  const active = item.isActive?.(state) ?? false;
  const disabled = item.isDisabled?.(state) ?? false;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={() => onCommand(item.command)}
      style={({ pressed }) => [
        styles.button,
        (active || pressed) && { backgroundColor: colors.pressed },
      ]}
    >
      <SymbolView
        name={item.icon}
        size={20}
        tintColor={disabled ? colors.tertiary : active ? colors.text : colors.secondary}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    height: EDITOR_TOOLBAR_HEIGHT,
    paddingHorizontal: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  items: { flexDirection: "row", alignItems: "center" },
  divider: { width: StyleSheet.hairlineWidth, height: 20, marginHorizontal: 6 },
  button: {
    width: 40,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
});
