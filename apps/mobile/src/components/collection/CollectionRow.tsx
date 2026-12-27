import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { rowValues } from "@/core/collection-row";
import type { Names, RowValue } from "@/core/collection-row";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type Props = {
  // None until its part of the view is read.
  row: ViewRow | undefined;
  properties: readonly DatabaseProperty[];
  names: Names;
  height: number;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
  // A long hold opens the page's menu.
  menu: PageKind;
};

export const CollectionRow = memo(function CollectionRow({ row, menu, ...rest }: Props) {
  const { colors } = useTheme();
  if (!row)
    return (
      <View style={[styles.waiting, { height: rest.height }]}>
        <View style={[styles.bar, { backgroundColor: colors.pressed }]} />
      </View>
    );
  const { onPrepare } = rest;
  return (
    <PageMenu
      page={row}
      kind={menu}
      label={spokenRow(row, rowValues(rest.properties, row, rest.names))}
    >
      {(onHold) => (
        <Row
          row={row}
          {...rest}
          onPrepare={(id) => {
            onHold();
            onPrepare(id);
          }}
        />
      )}
    </PageMenu>
  );
});

const spokenRow = (row: ViewRow, values: readonly RowValue[]) =>
  [row.title, ...values.map((value) => value.text)].join(", ");

type RowProps = Omit<Props, "row" | "menu"> & { row: ViewRow };

function Row({ row, properties, names, height, onPrepare, onOpen }: RowProps) {
  const { colors } = useTheme();
  const values = rowValues(properties, row, names);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spokenRow(row, values)}
      onPressIn={() => onPrepare(row.id)}
      onPress={() => onOpen(row.id)}
      style={({ pressed }) => [
        styles.row,
        // A held row is lifted off the list and needs its own ground.
        { height, backgroundColor: colors.surface, borderColor: colors.border },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      {row.properties.icon ? <PageMark properties={row.properties} /> : null}
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {row.title || "Untitled"}
        </Text>
        {values.length > 0 ? <ValueParts parts={values} /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "500" },
  waiting: { justifyContent: "center", paddingHorizontal: 20 },
  bar: { width: "55%", height: 12, borderRadius: 4 },
});
