import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo, useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { CheckMark } from "@/components/collection/CheckMark";
import { ValueParts } from "@/components/collection/ValueParts";
import { WaitingBar } from "@/components/collection/Waiting";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { useCheck } from "@/components/property/use-check";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { rowValues } from "@/core/collection-row";
import type { Names } from "@/core/collection-row";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type Props = {
  // None until its part of the view is read.
  row: ViewRow | undefined;
  // The checkbox at the front, if the view shows one.
  check: DatabaseProperty | undefined;
  properties: readonly DatabaseProperty[];
  names: Names;
  height: number;
  readOnly: boolean;
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
  // A long hold opens the page's menu.
  menu: PageKind;
};

export const CollectionRow = memo(function CollectionRow({ row, check, ...rest }: Props) {
  const { colors } = useTheme();
  if (!row)
    return (
      <View style={[styles.waiting, { height: rest.height, borderColor: colors.border }]}>
        <WaitingBar width="55%" />
        {rest.properties.length > 0 ? <WaitingBar width="35%" height={10} /> : null}
      </View>
    );
  // The list's place for this row can become another page's.
  if (check) return <CheckRow key={row.id} row={row} check={check} {...rest} />;
  return <MenuRow row={row} {...rest} />;
});

type RowProps = Omit<Props, "row" | "check"> & { row: ViewRow };
type Box = { name: string; on: boolean; toggle: (() => void) | undefined };

function CheckRow({ check, ...rest }: RowProps & { check: DatabaseProperty }) {
  const { row, readOnly } = rest;
  const { on, set } = useCheck(check, row);
  const toggle = () => set(!on);
  useEffect(() => {
    if (!readOnly)
      collectionProbeHooks()?.cell({ pageId: row.id, name: check.name, press: toggle });
  });
  return (
    <MenuRow {...rest} box={{ name: check.name, on, toggle: readOnly ? undefined : toggle }} />
  );
}

function MenuRow({ box, ...rest }: RowProps & { box?: Box }) {
  const { row, properties, names, menu, onPrepare } = rest;
  const label = [
    row.title,
    ...(box ? [`${box.name}: ${box.on ? "checked" : "not checked"}`] : []),
    ...rowValues(properties, row, names).map((value) => value.text),
  ].join(", ");
  return (
    <PageMenu
      page={row}
      kind={menu}
      label={label}
      // A screen reader has the row as one element, without the box in it.
      extra={
        box?.toggle
          ? {
              title: `${box.on ? "Uncheck" : "Check"} ${box.name}`,
              icon: box.on ? "square" : "checkmark.square",
              onPress: box.toggle,
            }
          : undefined
      }
    >
      {(onHold) => (
        <Row
          {...rest}
          box={box}
          label={label}
          onHold={onHold}
          onPrepare={(id) => {
            onHold();
            onPrepare(id);
          }}
        />
      )}
    </PageMenu>
  );
}

type FaceProps = RowProps & { box?: Box; label: string; onHold: () => void };

function Row(props: FaceProps) {
  const { row, box, label, properties, names, height, onHold, onPrepare, onOpen } = props;
  const { colors } = useTheme();
  const values = rowValues(properties, row, names);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPressIn={() => onPrepare(row.id)}
      onPress={() => onOpen(row.id)}
      style={({ pressed }) => [
        styles.row,
        // A held row is lifted off the list and needs its own ground.
        { height, backgroundColor: colors.surface, borderColor: colors.border },
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      {box ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={box.name}
          accessibilityState={{ checked: box.on }}
          // Where it cannot be ticked, a press there is one on the row.
          pointerEvents={box.toggle ? "auto" : "none"}
          // A hold here opens the row's menu too, and this press does not reach the row.
          onPressIn={onHold}
          onPress={box.toggle}
          style={styles.check}
        >
          <CheckMark on={box.on} />
        </Pressable>
      ) : null}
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
  // From the screen's edge to the title, as tall as the row.
  check: {
    alignSelf: "stretch",
    justifyContent: "center",
    marginLeft: -20,
    marginRight: -10,
    paddingLeft: 20,
    paddingRight: 12,
  },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "500" },
  waiting: {
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
