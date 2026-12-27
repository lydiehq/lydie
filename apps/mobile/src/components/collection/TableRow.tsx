import type { CollectionCell, CollectionTableRow } from "@lydie/contract/screens";
import { memo, useEffect } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import type { Dispatch } from "@/components/collection/body-props";
import { CheckMark } from "@/components/collection/CheckMark";
import { ValueParts } from "@/components/collection/ValueParts";
import { WaitingBar } from "@/components/collection/Waiting";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { ButtonFace } from "@/components/property/ButtonValue";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import type { TableColumn } from "@/core/collection-table";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type Props = {
  // None until its part of the view is read.
  row: CollectionTableRow | undefined;
  titleWidth: number;
  columns: readonly TableColumn[];
  offsets: readonly number[];
  // The columns [start, end) are drawn: those near the screen.
  start: number;
  end: number;
  height: number;
  scrollX: Animated.Value;
  menu: PageKind;
  dispatch: Dispatch;
};

export const TableRow = memo(function TableRow(props: Props) {
  const { row, titleWidth, columns, offsets, start, end, height, scrollX, menu } = props;
  const { dispatch } = props;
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
                  dispatch({ type: "pressPage", page: row.id });
                }}
                onOpen={() => dispatch({ type: "openPage", page: row.id })}
              />
            )}
          </PageMenu>
        ) : (
          <View style={styles.waiting}>
            <WaitingBar width="70%" />
          </View>
        )}
      </Animated.View>
      {columns.slice(start, end).map((column, i) => (
        <View
          // The row at this place can become another page.
          key={`${row?.id}:${column.id}`}
          style={[
            styles.cell,
            {
              left: titleWidth + offsets[start + i]!,
              width: column.width,
              borderColor: colors.border,
            },
          ]}
        >
          {row ? (
            <Cell column={column} cell={row.cells[start + i]!} row={row} dispatch={dispatch} />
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
  row: CollectionTableRow;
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
      {row.icon ? <PageMark properties={{ icon: row.icon }} size={17} /> : null}
      <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
        {row.title}
      </Text>
    </Pressable>
  );
}

type CellProps = {
  column: TableColumn;
  cell: CollectionCell;
  row: CollectionTableRow;
  dispatch: Dispatch;
};

function Cell({ column, cell, row, dispatch }: CellProps) {
  const { colors } = useTheme();
  const { id, name, type, press } = column;
  const { checked: on, values } = cell;
  const act = () => dispatch({ type: "pressCell", page: row.id, property: id });
  useEffect(() => {
    collectionProbeHooks()?.cell({ pageId: row.id, name, press: act });
  });
  if (type === "button")
    return (
      <View style={styles.button}>
        <ButtonFace
          label={column.button ?? name}
          enabled={column.enabled}
          busy={cell.busy}
          onPress={act}
        />
      </View>
    );

  const said =
    type === "checkbox"
      ? on
        ? "checked"
        : "not checked"
      : values.map((value) => value.text).join(", ") || "empty";
  return (
    <Pressable
      accessibilityRole={press === "toggle" ? "checkbox" : "button"}
      accessibilityLabel={`${name} of ${row.title}: ${said}`}
      accessibilityState={press === "toggle" ? { checked: on } : undefined}
      onPressIn={press === "open" ? () => dispatch({ type: "pressPage", page: row.id }) : undefined}
      onPress={act}
      style={({ pressed }) => [styles.press, pressed && { backgroundColor: colors.pressed }]}
    >
      {type === "checkbox" ? <CheckMark on={on} /> : <ValueParts parts={values} size={14} strong />}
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
