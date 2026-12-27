import type { DatabaseProperty } from "@lydie/contract";
import { useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, TextInput } from "react-native";
import type { KeyboardTypeOptions } from "react-native";

import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

const KEYBOARDS: Partial<Record<DatabaseProperty["type"], KeyboardTypeOptions>> = {
  // Not a number pad: "-", "%" and "1e3" are numbers too.
  number: "numbers-and-punctuation",
  url: "url",
  email: "email-address",
  phone: "phone-pad",
};

type Props = {
  pageId: string;
  name: string;
  type: DatabaseProperty["type"];
  // What the field starts with, and how the value reads while it is not being edited.
  text: string;
  shown: string;
  // What is typed shows at once as the value, or what is stored when it was refused.
  onWrite: (text: string) => void;
  // Alone in a sheet: it is being edited from the start.
  alone?: boolean;
};

// Text, numbers and addresses, edited where they stand. One line until it is being edited, so the
// head's height does not depend on what is in it.
export function InlineValue(props: Props) {
  const { pageId, name, type, text, shown, onWrite, alone = false } = props;
  const { colors } = useTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const typed = useRef<string | null>(null);

  const commit = () => {
    if (typed.current !== null) onWrite(typed.current);
    typed.current = null;
    setDraft(null);
  };
  const change = (next: string) => {
    typed.current = next;
    setDraft(next);
  };

  // Leaving the page or the app must not lose what was typed.
  const latest = useRef(commit);
  useEffect(() => {
    latest.current = commit;
    collectionProbeHooks()?.field({
      pageId,
      name,
      type(next) {
        change(next);
        commit();
      },
    });
  });
  useEffect(() => {
    const background = AppState.addEventListener("change", (state) => {
      if (state !== "active") latest.current();
    });
    return () => {
      background.remove();
      latest.current();
    };
  }, []);

  // A field of several lines has no ellipsis: at rest a long text would show parts of two lines.
  const resting = draft ?? shown;
  if (type === "text" && !alone && !editing && resting)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}: ${resting}`}
        onPress={() => setEditing(true)}
        style={styles.resting}
      >
        <Text numberOfLines={1} style={[styles.words, { color: colors.text }]}>
          {resting}
        </Text>
      </Pressable>
    );
  return (
    <TextInput
      accessibilityLabel={name}
      autoFocus={alone || editing}
      value={draft ?? (editing ? text : shown)}
      placeholder="Empty"
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      multiline={type === "text"}
      keyboardType={KEYBOARDS[type]}
      autoCapitalize={type === "text" ? "sentences" : "none"}
      autoCorrect={type === "text"}
      returnKeyType={type === "text" ? "default" : "done"}
      onFocus={() => setEditing(true)}
      onChangeText={change}
      onBlur={() => {
        setEditing(false);
        commit();
      }}
      style={[
        styles.field,
        { color: colors.text },
        alone
          ? [styles.alone, { backgroundColor: colors.pressed }]
          : editing
            ? styles.editing
            : styles.line,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  field: { flex: 1, fontSize: 15, lineHeight: 20, padding: 0 },
  words: { fontSize: 15, lineHeight: 20 },
  resting: { flex: 1, alignSelf: "stretch", justifyContent: "center" },
  line: { maxHeight: 24 },
  editing: { maxHeight: 160 },
  alone: {
    minHeight: 48,
    fontSize: 17,
    lineHeight: 23,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
});
