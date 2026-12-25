import type { DatabaseProperty, PropertyValue } from "@lydie/contract";
import { parseDateValue } from "@lydie/contract/collection";
import { useState } from "react";
import { ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { MonthGrid } from "@/components/property/MonthGrid";
import { PickNote, PickRow } from "@/components/property/PickList";
import { hasTime, withDay, withEnd, withTime } from "@/core/collection-row";
import type { DateEnd } from "@/core/collection-row";
import { useTheme } from "@/theme";

type Props = {
  property: DatabaseProperty;
  value: unknown;
  today: string;
  onWrite: (value: PropertyValue) => void;
  onDone: () => void;
};

export function DateSheet({ property, value, today, onWrite, onDone }: Props) {
  const { colors } = useTheme();
  const parts = parseDateValue(value);
  const time = hasTime(property, value);
  const ranged = Boolean(parts?.end);
  // Which end of a range a tapped day sets.
  const [which, setWhich] = useState<DateEnd>("start");
  const [wrong, setWrong] = useState(false);
  const end = ranged ? which : "start";
  const from = parts?.start.slice(0, 10) ?? null;

  const row = (each: DateEnd, label: string) => {
    const part = parts?.[each];
    return (
      <View key={each} style={styles.line}>
        <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
        <TextInput
          // Another value is another text to start from.
          key={part}
          accessibilityLabel={`${label} time`}
          defaultValue={part?.slice(11, 16)}
          placeholder="14:30"
          placeholderTextColor={colors.tertiary}
          selectionColor={colors.text}
          keyboardType="numbers-and-punctuation"
          returnKeyType="done"
          editable={Boolean(part)}
          onEndEditing={({ nativeEvent: { text } }) => {
            if (text === part?.slice(11, 16)) return;
            const next = withTime(value, each, text);
            setWrong(next === null);
            if (next) onWrite(next);
          }}
          style={[styles.time, { color: colors.text, backgroundColor: colors.pressed }]}
        />
      </View>
    );
  };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.sheet}
    >
      {ranged ? (
        <View style={styles.ends}>
          {(["start", "end"] as const).map((each) => (
            <View key={each} style={styles.end}>
              <PickRow
                label={each === "start" ? "Start" : "End"}
                selected={end === each}
                onPress={() => setWhich(each)}
              />
            </View>
          ))}
        </View>
      ) : null}
      <MonthGrid
        from={from}
        to={parts?.end?.slice(0, 10) ?? from}
        today={today}
        onPick={(day) => {
          onWrite(withDay(value, end, day, time));
          if (ranged) setWhich(end === "start" ? "end" : "start");
          else if (!time) onDone();
        }}
      />
      {time ? row("start", ranged ? "Starts at" : "Time") : null}
      {time && ranged ? row("end", "Ends at") : null}
      {wrong ? <PickNote>Type a time such as 14:30, with the end after the start.</PickNote> : null}
      {property.config.range || ranged ? (
        <View style={styles.line}>
          <Text style={[styles.label, { color: colors.text }]}>End date</Text>
          <Switch
            accessibilityLabel="End date"
            value={ranged}
            onValueChange={(on) => {
              setWhich(on ? "end" : "start");
              onWrite(withEnd(value, on, today));
            }}
          />
        </View>
      ) : null}
      <PickRow
        label="Today"
        onPress={() => {
          onWrite(withDay(ranged ? null : value, "start", today, time));
          if (!time) onDone();
        }}
      />
      {parts ? (
        <PickRow
          label="Clear"
          onPress={() => {
            onWrite(null);
            onDone();
          }}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingTop: 16, paddingBottom: 32 },
  ends: { flexDirection: "row" },
  end: { flex: 1 },
  line: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
  },
  label: { fontSize: 17 },
  time: {
    fontSize: 17,
    minWidth: 88,
    minHeight: 36,
    borderRadius: 8,
    paddingHorizontal: 10,
    textAlign: "center",
  },
});
