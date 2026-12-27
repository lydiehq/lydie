import { columnsInView } from "@lydie/contract/collection";
import { itemsOf } from "@lydie/contract/screens";
import type { CollectionItem, CollectionTableRow } from "@lydie/contract/screens";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import {
  Animated,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { BackEdge } from "@/components/collection/BackEdge";
import type { BodyProps } from "@/components/collection/body-props";
import { EmptyView } from "@/components/collection/EmptyView";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { NewPageRow } from "@/components/collection/NewPageRow";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { TableRow } from "@/components/collection/TableRow";
import { useRowsOnScreen } from "@/components/collection/use-rows-on-screen";
import { Waiting, WaitingGroup } from "@/components/collection/Waiting";
import { Icon } from "@/components/Icon";
import { tableHeights } from "@/core/collection-layout";
import { collectionProbeHooks, probeLines } from "@/core/collection-probe-hooks";
import { tableColumns } from "@/core/collection-table";
import type { TableColumn } from "@/core/collection-table";
import { useTheme } from "@/theme";

const WAITING_ROWS = 8;
const HEADER: { kind: "columns" } = { kind: "columns" };

// Rows and columns as on the desktop. The whole table scrolls sideways; the page's head and the
// titles are moved along with it by the native side, so they stand still.
export function CollectionTable(props: BodyProps<"table">) {
  const { body, viewId, menu, head, dispatch, onScrolled } = props;
  const { width: screen, fontScale } = useWindowDimensions();
  // Inside a view that scrolls sideways the system does not keep the list clear of the bar.
  const header = useHeaderHeight();
  const [scrollX] = useState(() => new Animated.Value(0));

  const { grouped, total, sections } = body;
  const items = itemsOf({ grouped, total, sections });
  const read = new Map(body.rows.map((row) => [row.position, row]));
  const heights = tableHeights(fontScale);
  const rows = useRowsOnScreen(dispatch, items, heights, heights.row);

  const table = { titleWidth: body.titleWidth, columns: body.columns };
  const { titleWidth, columns, offsets } = tableColumns(table, screen, fontScale);
  const width = Math.max(screen, titleWidth + offsets.at(-1)!);
  const beside = Math.max(0, screen - titleWidth);
  const [isAside, setAside] = useState(false);
  const [range, setRange] = useState({ start: 0, end: 4 });
  const end = Math.min(range.end, columns.length);
  const start = Math.min(range.start, end);

  const still = { width: screen, transform: [{ translateX: scrollX }] };
  const rowOf = (row: CollectionTableRow | undefined) => (
    <TableRow
      row={row}
      titleWidth={titleWidth}
      columns={columns}
      offsets={offsets}
      start={start}
      end={end}
      height={heights.row}
      scrollX={scrollX}
      menu={menu}
      dispatch={dispatch}
    />
  );
  useEffect(() => {
    collectionProbeHooks()?.list({
      viewId,
      isLoading: body.phase === "loading",
      lines: probeLines(body),
      columns: body.columns.map(({ name }) => name),
    });
  }, [viewId, body]);

  const topOf = (index: number) =>
    rows.headHeight + (index === 0 ? 0 : heights.row + (rows.offsets[index - 1] ?? 0));

  return (
    <View style={[styles.table, { paddingTop: Platform.OS === "ios" ? header : 0 }]}>
      <Animated.ScrollView
        horizontal
        bounces={false}
        overScrollMode="never"
        directionalLockEnabled
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={Animated.event<{ contentOffset: { x: number } }>(
          [{ nativeEvent: { contentOffset: { x: scrollX } } }],
          {
            useNativeDriver: true,
            listener: ({ nativeEvent }) => {
              setAside(nativeEvent.contentOffset.x > 0);
              const next = columnsInView(offsets, nativeEvent.contentOffset.x, beside);
              setRange((now) => (now.start === next.start && now.end === next.end ? now : next));
            },
          },
        )}
      >
        <FlatList<CollectionItem | typeof HEADER>
          style={{ width }}
          data={[HEADER, ...items]}
          extraData={[body, start, end]}
          keyExtractor={(item) =>
            item.kind === "columns"
              ? "columns"
              : item.kind === "group"
                ? `g:${item.section.id}`
                : String(item.position)
          }
          getItemLayout={(_, index) => ({
            index,
            length: topOf(index + 1) - topOf(index),
            offset: topOf(index),
          })}
          // Counted with the page's head before it.
          stickyHeaderIndices={[1]}
          windowSize={5}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          scrollEventThrottle={16}
          onLayout={({ nativeEvent }) => rows.onHeight(nativeEvent.layout.height)}
          onScroll={({ nativeEvent: { contentOffset } }) => {
            rows.onTop(contentOffset.y);
            onScrolled(contentOffset.y);
          }}
          ListHeaderComponent={
            <Animated.View
              style={still}
              onLayout={({ nativeEvent }) => rows.setHeadHeight(nativeEvent.layout.height)}
            >
              {head}
            </Animated.View>
          }
          renderItem={({ item }) => {
            if (item.kind === "columns")
              return (
                <ColumnNames
                  title={body.titleName}
                  titleWidth={titleWidth}
                  columns={columns}
                  height={heights.row}
                  scrollX={scrollX}
                  onPress={(property) => dispatch({ type: "showOptions", property })}
                />
              );
            if (item.kind === "group")
              return (
                <Animated.View style={still}>
                  <GroupHeader
                    group={item.section}
                    collapsed={item.section.collapsed}
                    height={heights.group}
                    onToggle={(section) => dispatch({ type: "toggleSection", section })}
                    onAdd={
                      body.canAddToSection
                        ? (section) => dispatch({ type: "newPage", section })
                        : undefined
                    }
                  />
                </Animated.View>
              );
            return rowOf(read.get(item.position));
          }}
          ListFooterComponent={
            body.phase === "loading" ? (
              <Waiting>
                {body.grouped ? <WaitingGroup height={heights.group} /> : null}
                {Array.from({ length: WAITING_ROWS }, (_, i) => (
                  <View key={i}>{rowOf(undefined)}</View>
                ))}
              </Waiting>
            ) : (
              <Animated.View style={still}>
                {body.canAdd ? <NewPageRow onPress={() => dispatch({ type: "newPage" })} /> : null}
                {body.phase === "ready" ? null : <EmptyView message={body.message} />}
              </Animated.View>
            )
          }
        />
      </Animated.ScrollView>
      {/* Its rows do not scroll or open from there, so only while there is something to scroll back. */}
      {isAside ? <BackEdge /> : null}
    </View>
  );
}

type NamesProps = {
  title: string;
  titleWidth: number;
  columns: readonly TableColumn[];
  height: number;
  scrollX: Animated.Value;
  onPress: (propertyId: string) => void;
};

function ColumnNames(props: NamesProps) {
  const { title, titleWidth, columns, height, scrollX, onPress } = props;
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.names,
        { height, backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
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
        <Text
          numberOfLines={1}
          accessibilityRole="header"
          style={[styles.name, styles.title, { color: colors.secondary }]}
        >
          {title}
        </Text>
      </Animated.View>
      {columns.map(({ id, name, type, sorted, width }) => {
        const order = sorted ? (sorted === "asc" ? ", ascending" : ", descending") : "";
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={`${name}${order}`}
            accessibilityHint="Sorts or filters by it"
            disabled={type === "button"}
            onPress={() => onPress(id)}
            style={({ pressed }) => [
              styles.column,
              { width, borderColor: colors.border },
              pressed && { backgroundColor: colors.pressed },
            ]}
          >
            <Icon name={TYPE_SYMBOLS[type]} size={13} color={colors.tertiary} />
            <Text numberOfLines={1} style={[styles.name, { color: colors.secondary }]}>
              {name}
            </Text>
            {sorted ? (
              <Icon
                name={
                  sorted === "asc"
                    ? { ios: "arrow.up", android: "arrow_upward" }
                    : { ios: "arrow.down", android: "arrow_downward" }
                }
                size={11}
                weight="semibold"
                color={colors.secondary}
              />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  table: { flex: 1 },
  content: { paddingBottom: 120 },
  names: {
    flexDirection: "row",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  still: {
    zIndex: 1,
    justifyContent: "center",
    paddingRight: 10,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  column: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  title: { paddingLeft: 20 },
  name: { flexShrink: 1, fontSize: 13, lineHeight: 18 },
});
