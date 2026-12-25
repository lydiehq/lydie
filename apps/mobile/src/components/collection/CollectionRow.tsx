import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { PageMark } from "@/components/PageMark";
import { rowValues } from "@/core/collection";
import { useTheme } from "@/theme";

type Props = {
  // None until its part of the view is read.
  row: ViewRow | undefined;
  properties: readonly DatabaseProperty[];
  names: ReadonlyMap<string, string>;
  height: number;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export const CollectionRow = memo(function CollectionRow({
  row,
  properties,
  names,
  height,
  onPrepare,
  onOpen,
}: Props) {
  const { colors, options } = useTheme();
  if (!row) return <View style={{ height }} />;
  const values = rowValues(properties, row, names);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, ...values.map((value) => value.text)].join(", ")}
      onPressIn={() => onPrepare(row.id)}
      onPress={() => onOpen(row.id)}
      style={({ pressed }) => [
        styles.row,
        { height },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <PageMark properties={row.properties} />
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {row.title}
        </Text>
        {values.length > 0 ? (
          <View style={styles.values}>
            {values.map(({ key, text, color }) => (
              <Text
                key={key}
                numberOfLines={1}
                style={[
                  styles.value,
                  color
                    ? [
                        styles.chip,
                        { backgroundColor: options[color].fill, color: options[color].text },
                      ]
                    : { color: colors.secondary },
                ]}
              >
                {text}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 20 },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 17, lineHeight: 22 },
  // One line: what does not fit is cut at the edge.
  values: { flexDirection: "row", alignItems: "center", gap: 8, overflow: "hidden" },
  value: { fontSize: 13, lineHeight: 18, flexShrink: 0, maxWidth: 220 },
  chip: { paddingHorizontal: 7, paddingVertical: 1, borderRadius: 5, overflow: "hidden" },
});
