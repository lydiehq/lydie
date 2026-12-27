import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import type { ExtraAction } from "@/components/PageMenu";
import { rowValues } from "@/core/collection-row";
import type { Names } from "@/core/collection-row";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type Props = {
  row: ViewRow;
  properties: readonly DatabaseProperty[];
  names: Names;
  menu: PageKind;
  // Puts the card in another column: in its menu, or where there is none, what a long hold does.
  regroup?: Omit<ExtraAction, "onPress"> & { onPress: (row: ViewRow) => void };
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export const CollectionCard = memo(function CollectionCard(props: Props) {
  const { row, properties, names, menu, regroup, onPrepare, onOpen } = props;
  // A property has its own line, as on the desktop.
  const lines = properties
    .map((property) => ({ id: property.id, parts: rowValues([property], row, names) }))
    .filter(({ parts }) => parts.length > 0);
  const label = [row.title, ...lines.flatMap(({ parts }) => parts.map((p) => p.text))].join(", ");
  const extra = regroup ? { ...regroup, onPress: () => regroup.onPress(row) } : undefined;
  return (
    <PageMenu page={row} kind={menu} label={label} extra={extra}>
      {(onHold) => (
        <Card
          row={row}
          lines={lines}
          label={label}
          onLongPress={Platform.OS === "ios" ? undefined : extra?.onPress}
          onPrepare={() => {
            onHold();
            onPrepare(row.id);
          }}
          onOpen={() => onOpen(row.id)}
        />
      )}
    </PageMenu>
  );
});

type CardProps = {
  row: ViewRow;
  lines: readonly { id: string; parts: ReturnType<typeof rowValues> }[];
  label: string;
  onLongPress?: () => void;
  onPrepare: () => void;
  onOpen: () => void;
};

// Ignores what the menu's link hands its child, which would replace the pressed style.
function Card({ row, lines, label, onLongPress, onPrepare, onOpen }: CardProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPressIn={onPrepare}
      onPress={onOpen}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: colors.raised, borderColor: colors.border },
        pressed && styles.pressed,
      ]}
    >
      <View style={styles.head}>
        {row.properties.icon ? <PageMark properties={row.properties} size={17} /> : null}
        <Text style={[styles.title, { color: colors.text }]}>{row.title || "Untitled"}</Text>
      </View>
      {lines.map(({ id, parts }) => (
        <ValueParts key={id} parts={parts} wrap />
      ))}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    minHeight: 44,
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pressed: { opacity: 0.6 },
  head: { flexDirection: "row", gap: 6 },
  title: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: "500" },
});
