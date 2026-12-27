import type { CapturesState } from "@lydie/contract/screens";
import { StyleSheet, Switch, Text, View } from "react-native";

import { Note } from "@/components/FormControls";
import { useTheme } from "@/theme";

type Props = {
  widgets: NonNullable<CapturesState["widgets"]>;
  onChange: (on: boolean) => void;
};

export function WidgetTitles({ widgets: { label, note, on, enabled }, onChange }: Props) {
  const { colors } = useTheme();
  return (
    <View style={styles.setting}>
      <View style={styles.row}>
        <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
        <Switch
          accessibilityLabel={label}
          disabled={!enabled}
          value={on}
          onValueChange={onChange}
        />
      </View>
      <Note>{note}</Note>
    </View>
  );
}

const styles = StyleSheet.create({
  setting: { gap: 4, paddingTop: 8 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: 12 },
  label: { flex: 1, fontSize: 17 },
});
