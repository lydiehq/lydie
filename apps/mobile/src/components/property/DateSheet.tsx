import type { EditPropertyAction, EditPropertyEditor } from "@lydie/contract/screens";
import { ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { MonthGrid } from "@/components/property/MonthGrid";
import { PickNote, PickRow } from "@/components/property/PickList";
import { useTheme } from "@/theme";

type Props = {
  editor: Extract<EditPropertyEditor, { kind: "date" }>;
  dispatch: (action: EditPropertyAction) => void;
};

export function DateSheet({ editor, dispatch }: Props) {
  const { colors } = useTheme();
  const { from, to, today, end, times, note, ranged, canClear } = editor;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.sheet}
    >
      {end ? (
        <View style={styles.ends}>
          {(["start", "end"] as const).map((each) => (
            <View key={each} style={styles.end}>
              <PickRow
                label={each === "start" ? "Start" : "End"}
                selected={end === each}
                onPress={() => dispatch({ type: "pickEnd", end: each })}
              />
            </View>
          ))}
        </View>
      ) : null}
      <MonthGrid
        from={from}
        to={to}
        today={today}
        onPick={(day) => dispatch({ type: "pickDay", day })}
      />
      {times.map(({ end: which, label, text, enabled }) => (
        <View key={which} style={styles.line}>
          <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
          <TextInput
            // Another value is another text to start from.
            key={text}
            accessibilityLabel={`${label} time`}
            defaultValue={text}
            placeholder="14:30"
            placeholderTextColor={colors.tertiary}
            selectionColor={colors.text}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
            editable={enabled}
            onEndEditing={({ nativeEvent }) => {
              if (nativeEvent.text !== text)
                dispatch({ type: "typeTime", end: which, text: nativeEvent.text });
            }}
            style={[styles.time, { color: colors.text, backgroundColor: colors.pressed }]}
          />
        </View>
      ))}
      {note ? <PickNote>{note}</PickNote> : null}
      {ranged === null ? null : (
        <View style={styles.line}>
          <Text style={[styles.label, { color: colors.text }]}>End date</Text>
          <Switch
            accessibilityLabel="End date"
            value={ranged}
            onValueChange={(on) => dispatch({ type: "setRanged", on })}
          />
        </View>
      )}
      <PickRow label="Today" onPress={() => dispatch({ type: "pickToday" })} />
      {canClear ? <PickRow label="Clear" onPress={() => dispatch({ type: "clear" })} /> : null}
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
