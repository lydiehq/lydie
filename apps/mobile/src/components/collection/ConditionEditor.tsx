import type { ViewOptionsAction, ViewOptionsPage } from "@lydie/contract/screens";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { MonthGrid } from "@/components/property/MonthGrid";
import { PickRow } from "@/components/property/PickList";
import { useTheme } from "@/theme";

type Condition = Extract<ViewOptionsPage, { kind: "condition" }>;
type Props = { page: Condition; dispatch: (action: ViewOptionsAction) => void };

export function ConditionEditor({ page, dispatch }: Props) {
  const { colors } = useTheme();
  const { operators, value, canRemove } = page;
  return (
    <View>
      {operators.length > 1 ? (
        <View accessibilityRole="radiogroup" style={styles.ops}>
          {operators.map(({ id, label, selected }) => (
            <Pressable
              key={id}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              hitSlop={4}
              onPress={() => dispatch({ type: "pickOperator", operator: id })}
              style={[styles.op, { backgroundColor: selected ? colors.text : colors.pressed }]}
            >
              <Text style={[styles.opText, { color: selected ? colors.surface : colors.text }]}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {value.kind === "choices" ? (
        <>
          {value.choices.map(({ id, label, color, selected }) => (
            <PickRow
              key={id}
              label={label}
              selected={selected}
              onPress={() => dispatch({ type: "pickValue", value: id })}
            >
              {color ? <ValueParts parts={[{ key: id, text: label, color }]} size={16} /> : null}
            </PickRow>
          ))}
          {value.day ? (
            <View style={styles.month}>
              <MonthGrid
                from={value.day.selected}
                to={null}
                today={value.day.today}
                onPick={(day) => dispatch({ type: "pickDay", day })}
              />
            </View>
          ) : null}
        </>
      ) : value.kind === "text" ? (
        <Field value={value} onType={(text) => dispatch({ type: "typeValue", text })} />
      ) : null}
      {canRemove ? (
        <PickRow label="Remove this filter" onPress={() => dispatch({ type: "removeCondition" })} />
      ) : null}
    </View>
  );
}

type FieldProps = {
  value: Extract<Condition["value"], { kind: "text" }>;
  onType: (text: string) => void;
};

function Field({ value: { text, number, label, placeholder }, onType }: FieldProps) {
  const { colors } = useTheme();
  const [typed, setTyped] = useState(text);
  return (
    <TextInput
      accessibilityLabel={label}
      autoFocus={text === ""}
      value={typed}
      placeholder={placeholder}
      placeholderTextColor={colors.tertiary}
      selectionColor={colors.text}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={number ? "numbers-and-punctuation" : "default"}
      returnKeyType="done"
      clearButtonMode="while-editing"
      onChangeText={(next) => {
        setTyped(next);
        onType(next);
      }}
      style={[styles.field, { color: colors.text, backgroundColor: colors.pressed }]}
    />
  );
}

const styles = StyleSheet.create({
  ops: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  op: { minHeight: 36, justifyContent: "center", borderRadius: 18, paddingHorizontal: 14 },
  opText: { fontSize: 15, lineHeight: 20, fontWeight: "500" },
  field: {
    fontSize: 17,
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 14,
    marginHorizontal: 20,
    marginBottom: 8,
  },
  month: { paddingTop: 16 },
});
