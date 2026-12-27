import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo, useEffect } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import { CheckMark } from "@/components/collection/CheckMark";
import { ValueParts } from "@/components/collection/ValueParts";
import { WaitingBar } from "@/components/collection/Waiting";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { ButtonValue } from "@/components/property/ButtonValue";
import { useCheck } from "@/components/property/use-check";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { valueParts } from "@/core/collection-row";
import type { Names } from "@/core/collection-row";
import { cellPress } from "@/core/collection-table";
import type { TableColumn } from "@/core/collection-table";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type Props = {
  // None until its part of the view is read.
  row: ViewRow | undefined;
  titleWidth: number;
  columns: readonly TableColumn[];
  offsets: readonly number[];
  // The columns [start, end) are drawn: those near the screen.
  start: number;
  end: number;
  names: Names;
  height: number;
  scrollX: Animated.Value;
  readOnly: boolean;
  menu: PageKind;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
  onEdit: (page: string, property: string) => void;
};

export const TableRow = memo(function TableRow(props: Props) {
  const { row, titleWidth, columns, offsets, start, end, names, height, scrollX } = props;
  const { readOnly, menu, onPrepare, onOpen, onEdit } = props;
  const { colors } = useTheme();
  return (
    <View style={[styles.row, { height, borderColor: colors.border }]}>
      <Animated.View
        style={[
          styles.still,
          {
            width: titleWidth,
            backgroundColor: colors.surface,
            borderColor: colors.border,
            transform: [{ translateX: scrollX }],
          },
        ]}
      >
        {row ? (
          <PageMenu page={row} kind={menu}>
            {(onHold) => (
              <TitleCell
                row={row}
                width={titleWidth}
                height={height}
                onPrepare={() => {
                  onHold();
                  onPrepare(row.id);
                }}
                onOpen={() => onOpen(row.id)}
              />
            )}
          </PageMenu>
        ) : (
          <View style={styles.waiting}>
            <WaitingBar width="70%" />
          </View>
        )}
      </Animated.View>
      {columns.slice(start, end).map(({ property, width }, i) => (
        <View
          // The row at this place can become another page.
          key={`${row?.id}:${property.id}`}
          style={[
            styles.cell,
            { left: titleWidth + offsets[start + i]!, width, borderColor: colors.border },
          ]}
        >
          {row ? (
            <Cell
              property={property}
              row={row}
              names={names}
              readOnly={readOnly}
              onPrepare={onPrepare}
              onOpen={onOpen}
              onEdit={onEdit}
            />
          ) : (
            <View style={styles.press}>
              <WaitingBar width="60%" />
            </View>
          )}
        </View>
      ))}
    </View>
  );
});

type TitleProps = {
  row: ViewRow;
  width: number;
  height: number;
  onPrepare: () => void;
  onOpen: () => void;
};

// Ignores what the menu's link hands its child, which would replace the pressed style.
function TitleCell({ row, width, height, onPrepare, onOpen }: TitleProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.title}
      onPressIn={onPrepare}
      onPress={onOpen}
      style={({ pressed }) => [
        styles.title,
        // The table's lines are around it.
        { width: width - 1, height: height - 1, backgroundColor: colors.surface },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      {row.properties.icon ? <PageMark properties={row.properties} size={17} /> : null}
      <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
        {row.title || "Untitled"}
      </Text>
    </Pressable>
  );
}

type CellProps = {
  property: DatabaseProperty;
  row: ViewRow;
  names: Names;
  readOnly: boolean;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
  onEdit: (page: string, property: string) => void;
};

function Cell(props: CellProps) {
  const { property, row, names, readOnly, onPrepare, onOpen, onEdit } = props;
  const { colors } = useTheme();
  const { id, name, type } = property;
  const { on, set } = useCheck(property, row);
  const press = cellPress(property, readOnly);
  const act = () => {
    if (press === "edit") onEdit(row.id, id);
    else if (press === "toggle") set(!on);
    else onOpen(row.id);
  };
  useEffect(() => {
    collectionProbeHooks()?.cell({ pageId: row.id, name, press: act });
  });
  if (type === "button")
    return (
      <View style={styles.button}>
        <ButtonValue property={property} rowId={row.id} readOnly={readOnly} />
      </View>
    );

  const parts = valueParts(property, row, names);
  const said =
    type === "checkbox"
      ? on
        ? "checked"
        : "not checked"
      : parts.map((part) => part.text).join(", ") || "empty";
  return (
    <Pressable
      accessibilityRole={press === "toggle" ? "checkbox" : "button"}
      accessibilityLabel={`${name} of ${row.title}: ${said}`}
      accessibilityState={press === "toggle" ? { checked: on } : undefined}
      onPressIn={press === "open" ? () => onPrepare(row.id) : undefined}
      onPress={act}
      style={({ pressed }) => [styles.press, pressed && { backgroundColor: colors.pressed }]}
    >
      {type === "checkbox" ? <CheckMark on={on} /> : <ValueParts parts={parts} size={14} strong />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { borderBottomWidth: StyleSheet.hairlineWidth },
  still: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
    justifyContent: "center",
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  title: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 20,
    paddingRight: 10,
  },
  name: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: "500" },
  waiting: { paddingLeft: 20, paddingRight: 10 },
  cell: {
    position: "absolute",
    top: 0,
    bottom: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
  },
  button: { flex: 1, paddingHorizontal: 8 },
  press: { flex: 1, justifyContent: "center", paddingHorizontal: 10 },
});
