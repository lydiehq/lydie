import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import type { ExtraAction } from "@/components/PageMenu";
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
  // A board's own action on a card: in its menu, or where there is none, what a long hold does.
  regroup?: Omit<ExtraAction, "onPress"> & { onPress: (row: ViewRow) => void };
  // A long hold opens the page's menu.
  menu?: PageKind;
};

export const CollectionRow = memo(function CollectionRow({ row, menu, regroup, ...rest }: Props) {
  if (!row) return <View style={{ height: rest.height }} />;
  const onRegroup = regroup ? () => regroup.onPress(row) : undefined;
  if (!menu) return <Row row={row} {...rest} />;
  const { onPrepare } = rest;
  return (
    <PageMenu
      page={row}
      kind={menu}
      label={spokenRow(row, rowValues(rest.properties, row, rest.names))}
      extra={regroup && onRegroup ? { ...regroup, onPress: onRegroup } : undefined}
    >
      {(onHold) => (
        <Row
          row={row}
          {...rest}
          onLongPress={Platform.OS === "ios" ? undefined : onRegroup}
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

type RowProps = Omit<Props, "row" | "menu" | "regroup"> & {
  row: ViewRow;
  onLongPress?: () => void;
};

function Row({ row, properties, names, height, onPrepare, onOpen, onLongPress }: RowProps) {
  const { colors } = useTheme();
  const values = rowValues(properties, row, names);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={spokenRow(row, values)}
      onPressIn={() => onPrepare(row.id)}
      onPress={() => onOpen(row.id)}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.row,
        // A held row is lifted off the list and needs its own ground.
        { height, backgroundColor: colors.surface },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <PageMark properties={row.properties} />
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {row.title}
        </Text>
        {values.length > 0 ? <ValueParts parts={values} /> : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 20 },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 17, lineHeight: 22 },
});
