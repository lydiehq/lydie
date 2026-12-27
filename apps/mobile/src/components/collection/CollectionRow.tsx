import type { CollectionCheck, CollectionRow as RowState } from "@lydie/contract/screens";
import { memo, useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import type { Dispatch } from "@/components/collection/body-props";
import { CheckMark } from "@/components/collection/CheckMark";
import { ValueParts } from "@/components/collection/ValueParts";
import { WaitingBar } from "@/components/collection/Waiting";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { ROW, RowSurface } from "@/components/RowSurface";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type Props = {
  // None until its part of the view is read.
  row: RowState | undefined;
  // The checkbox at the front, if the view shows one.
  check: CollectionCheck | null;
  // Whether rows have a second line, for one that is not read yet.
  hasValues: boolean;
  height: number;
  canEdit: boolean;
  dispatch: Dispatch;
  // A long hold opens the page's menu.
  menu: PageKind;
};

export const CollectionRow = memo(function CollectionRow({ row, check, ...rest }: Props) {
  if (!row)
    return (
      <View style={[styles.waiting, { height: rest.height }]}>
        <WaitingBar width="55%" />
        {rest.hasValues ? <WaitingBar width="35%" height={10} /> : null}
      </View>
    );
  // The list's place for this row can become another page's.
  if (check) return <CheckRow key={row.id} row={row} check={check} {...rest} />;
  return <MenuRow row={row} {...rest} />;
});

type RowProps = Omit<Props, "row" | "check" | "hasValues"> & { row: RowState };
type Box = { name: string; on: boolean; toggle: (() => void) | undefined };

function CheckRow({ check, ...rest }: RowProps & { check: CollectionCheck }) {
  const { row, canEdit, dispatch } = rest;
  const toggle = () => dispatch({ type: "pressCell", page: row.id, property: check.id });
  useEffect(() => {
    if (canEdit) collectionProbeHooks()?.cell({ pageId: row.id, name: check.name, press: toggle });
  });
  return (
    <MenuRow
      {...rest}
      box={{ name: check.name, on: row.checked, toggle: canEdit ? toggle : undefined }}
    />
  );
}

function MenuRow({ box, ...rest }: RowProps & { box?: Box }) {
  const { row, menu, dispatch } = rest;
  const label = [
    row.title,
    ...(box ? [`${box.name}: ${box.on ? "checked" : "not checked"}`] : []),
    ...row.values.map((value) => value.text),
  ].join(", ");
  return (
    <View style={styles.inset}>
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
            onPrepare={() => {
              onHold();
              dispatch({ type: "pressPage", page: row.id });
            }}
          />
        )}
      </PageMenu>
    </View>
  );
}

type FaceProps = Pick<RowProps, "row" | "height" | "dispatch"> & {
  box?: Box;
  label: string;
  onHold: () => void;
  onPrepare: () => void;
};

function Row(props: FaceProps) {
  const { row, box, label, height, dispatch, onHold, onPrepare } = props;
  const { colors } = useTheme();
  const { values } = row;
  return (
    <RowSurface
      accessibilityLabel={label}
      onPressIn={onPrepare}
      onPress={() => dispatch({ type: "openPage", page: row.id })}
      style={{ height: height - ROW.space }}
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
      {row.icon ? <PageMark properties={{ icon: row.icon }} /> : null}
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {row.title}
        </Text>
        {values.length > 0 ? <ValueParts parts={values} /> : null}
      </View>
    </RowSurface>
  );
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: ROW.inset },
  // From the row's edge to the title, as tall as the row.
  check: {
    alignSelf: "stretch",
    justifyContent: "center",
    marginLeft: -ROW.pad,
    marginRight: -ROW.gap,
    paddingHorizontal: ROW.pad,
  },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: "500" },
  waiting: { justifyContent: "center", gap: 10, paddingHorizontal: ROW.inset + ROW.pad },
});
