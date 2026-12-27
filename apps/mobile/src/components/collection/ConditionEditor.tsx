import type { DatabaseProperty, FilterCondition, FilterOp, FilterScalar } from "@lydie/contract";
import {
  needsValue,
  opLabel,
  optionsOf,
  parseNumberInput,
  RELATIVE_DATES,
} from "@lydie/contract/collection";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { MonthGrid } from "@/components/property/MonthGrid";
import { PickRow } from "@/components/property/PickList";
import {
  conditionOf,
  conditionValues,
  filterKind,
  hasValue,
  offeredOps,
  singleOp,
  toggledValue,
} from "@/core/collection-filter";
import { useAsking, useNames } from "@/core/collection-hooks";
import { useTheme } from "@/theme";

const ME: FilterScalar = { me: true };

type Props = {
  property: DatabaseProperty;
  // Null for one that is being made.
  condition: FilterCondition | null;
  // Null while there is nothing to compare with.
  onChange: (condition: FilterCondition | null) => void;
};

export function ConditionEditor({ property, condition, onChange }: Props) {
  const { colors } = useTheme();
  const { me, today } = useAsking();
  const names = useNames();
  const { type } = property;
  const kind = filterKind(type);
  // What was picked, also while it is no condition yet.
  const [draft, setDraft] = useState(() => ({
    op: condition ? singleOp(condition, type) : (offeredOps(type)[0] ?? "isNotEmpty"),
    values: condition ? conditionValues(condition) : [],
  }));
  const { op, values } = draft;
  const [typed, setTyped] = useState(() =>
    typeof values[0] === "object" || values[0] === undefined ? "" : String(values[0]),
  );
  const write = (next: { op: FilterOp; values: FilterScalar[] }) => {
    setDraft(next);
    onChange(conditionOf(property, next.op, next.values));
  };
  const setValues = (next: FilterScalar[]) => write({ op, values: next });
  // One the phone does not offer, as "starts with", stays among the choices.
  const ops = [...new Set([...offeredOps(type), op])];
  const [day] = values;

  return (
    <View>
      {ops.length > 1 ? (
        <View accessibilityRole="radiogroup" style={styles.ops}>
          {ops.map((each) => {
            const selected = each === op;
            return (
              <Pressable
                key={each}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                hitSlop={4}
                onPress={() => write({ op: each, values })}
                style={[styles.op, { backgroundColor: selected ? colors.text : colors.pressed }]}
              >
                <Text style={[styles.opText, { color: selected ? colors.surface : colors.text }]}>
                  {opLabel(each, type)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {!needsValue(op) ? null : kind === "options" ? (
        optionsOf(property).map(({ name, color }) => (
          <PickRow
            key={name}
            label={name}
            selected={hasValue(values, name)}
            onPress={() => setValues(toggledValue(values, name))}
          >
            <ValueParts parts={[{ key: name, text: name, color }]} size={16} />
          </PickRow>
        ))
      ) : kind === "people" ? (
        <>
          <PickRow
            label="Me"
            selected={hasValue(values, ME)}
            onPress={() => setValues(toggledValue(values, ME))}
          />
          {[...names]
            .filter(([id]) => id !== me)
            .map(([id, name]) => (
              <PickRow
                key={id}
                label={name}
                selected={hasValue(values, id)}
                onPress={() => setValues(toggledValue(values, id))}
              />
            ))}
        </>
      ) : kind === "checkbox" ? (
        [true, false].map((on) => (
          <PickRow
            key={String(on)}
            label={on ? "Checked" : "Not checked"}
            selected={hasValue(values, on)}
            onPress={() => setValues([on])}
          />
        ))
      ) : kind === "date" ? (
        <>
          {RELATIVE_DATES.map(({ label, value }) => (
            <PickRow
              key={label}
              label={label}
              selected={hasValue(values, value)}
              onPress={() => setValues([value])}
            />
          ))}
          <View style={styles.month}>
            <MonthGrid
              from={typeof day === "string" ? day.slice(0, 10) : null}
              to={null}
              today={today}
              onPick={(picked) => setValues([picked])}
            />
          </View>
        </>
      ) : (
        <TextInput
          accessibilityLabel={`${property.name} ${opLabel(op, type)}`}
          autoFocus={values.length === 0}
          value={typed}
          placeholder={kind === "number" ? "A number" : "Text"}
          placeholderTextColor={colors.tertiary}
          selectionColor={colors.text}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={kind === "number" ? "numbers-and-punctuation" : "default"}
          returnKeyType="done"
          clearButtonMode="while-editing"
          onChangeText={(text) => {
            setTyped(text);
            const value = kind === "number" ? parseNumberInput(text) : text.trim();
            setValues(value === null || value === "" ? [] : [value]);
          }}
          style={[styles.field, { color: colors.text, backgroundColor: colors.pressed }]}
        />
      )}
      {condition ? (
        <PickRow label="Remove this filter" onPress={() => write({ op, values: [] })} />
      ) : null}
    </View>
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
