import type { DatabaseProperty, PropertyValue } from "@lydie/contract";
import { useEffect, useRef, useState } from "react";
import { Alert, AppState, Pressable, StyleSheet, Text, TextInput } from "react-native";
import type { KeyboardTypeOptions } from "react-native";

import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { fieldText, typedValue } from "@/core/collection-row";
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
  property: DatabaseProperty;
  value: unknown;
  // How the value reads while it is not being edited.
  shown: string;
  // Resolves to false when it could not be written.
  onWrite: (value: PropertyValue) => Promise<boolean>;
  // Alone in a sheet: it is being edited from the start.
  alone?: boolean;
};

// Text, numbers and addresses, edited where they stand. One line until it is being edited, so the
// head's height does not depend on what is in it.
export function InlineValue({ pageId, property, value, shown, onWrite, alone = false }: Props) {
  const { colors } = useTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const typed = useRef<string | null>(null);

  const commit = () => {
    const text = typed.current;
    typed.current = null;
    if (text === null || text === fieldText(value)) {
      setDraft(null);
      return;
    }
    const next = typedValue(property.type, text);
    if (next === undefined) {
      setDraft(null);
      Alert.alert("Not a number", `“${text}” cannot be the ${property.name}.`);
      return;
    }
    // Written as it was ("5.0" for 5): nothing will come back to replace the draft.
    if (next === (value ?? null)) setDraft(null);
    else
      void onWrite(next).then((written) => {
        if (!written) setDraft(null);
      });
  };
  const change = (text: string) => {
    typed.current = text;
    setDraft(text);
  };

  // The draft stands until the written value is back, so the old one never flashes.
  useEffect(() => {
    if (typed.current === null) setDraft(null);
  }, [value]);

  // Leaving the page or the app must not lose what was typed.
  const latest = useRef(commit);
  useEffect(() => {
    latest.current = commit;
    collectionProbeHooks()?.field({
      pageId,
      name: property.name,
      type(text) {
        change(text);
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
  if (property.type === "text" && !alone && !editing && resting)
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${property.name}: ${resting}`}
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
      accessibilityLabel={property.name}
      autoFocus={alone || editing}
      value={draft ?? (editing ? fieldText(value) : shown)}
      placeholder="Empty"
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      multiline={property.type === "text"}
      keyboardType={KEYBOARDS[property.type]}
      autoCapitalize={property.type === "text" ? "sentences" : "none"}
      autoCorrect={property.type === "text"}
      returnKeyType={property.type === "text" ? "default" : "done"}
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
