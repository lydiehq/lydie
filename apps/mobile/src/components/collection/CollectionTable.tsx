import type { DatabaseDefinition, DatabaseView, GroupKey, ViewRow } from "@lydie/contract";
import { isSheet } from "@lydie/contract";
import { columnsInView } from "@lydie/contract/collection";
import { useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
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
import { EmptyView } from "@/components/collection/EmptyView";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { NewPageRow } from "@/components/collection/NewPageRow";
import { TYPE_SYMBOLS } from "@/components/collection/symbols";
import { TableRow } from "@/components/collection/TableRow";
import { usePrefetchRows } from "@/components/collection/use-prefetch-rows";
import { useRowsOnScreen } from "@/components/collection/use-rows-on-screen";
import { Waiting, WaitingGroup } from "@/components/collection/Waiting";
import { Icon } from "@/components/Icon";
import { useOpenPage } from "@/components/use-open-page";
import { takesPages } from "@/core/collection";
import type { ListItem } from "@/core/collection";
import { useCollectionList, useNames } from "@/core/collection-hooks";
import { tableHeights } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { tableColumns } from "@/core/collection-table";
import type { TableColumn } from "@/core/collection-table";
import { useTheme } from "@/theme";

const WAITING_ROWS = 8;
const HEADER: { kind: "columns" } = { kind: "columns" };

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  edited: boolean;
  head: ReactNode;
  search: string;
  readOnly: boolean;
  // Makes a page, in a group if one is named; left out where nothing can be made.
  onAdd?: (group?: GroupKey) => void;
  onScrolled: (offset: number) => void;
};

// Rows and columns as on the desktop. The whole table scrolls sideways; the page's head and the
// titles are moved along with it by the native side, so they stand still.
export function CollectionTable(props: Props) {
  const { definition, view, edited, head, search, readOnly, onAdd, onScrolled } = props;
  const router = useRouter();
  const { width: screen, fontScale } = useWindowDimensions();
  // Inside a view that scrolls sideways the system does not keep the list clear of the bar.
  const header = useHeaderHeight();
  const { prepare, open } = useOpenPage();
  const names = useNames();
  const [scrollX] = useState(() => new Animated.Value(0));

  const { list, items, rowAt, isLoading, error } = useCollectionList(definition, view, search);
  const heights = tableHeights(fontScale);
  const rows = useRowsOnScreen(
    list,
    { items, rowAt },
    heights,
    usePrefetchRows(definition),
    heights.row,
  );

  const { titleWidth, columns, offsets } = tableColumns(definition, view, screen, fontScale);
  const width = Math.max(screen, titleWidth + offsets.at(-1)!);
  const beside = Math.max(0, screen - titleWidth);
  const [isAside, setAside] = useState(false);
  const [range, setRange] = useState({ start: 0, end: 4 });
  const end = Math.min(range.end, columns.length);
  const start = Math.min(range.start, end);

  const grouping = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const grouped = view.config.groupBy !== null;
  const still = { width: screen, transform: [{ translateX: scrollX }] };
  const edit = (page: string, property: string) =>
    router.push({ pathname: "/property", params: { page, property } });
  const rowOf = (row: ViewRow | undefined) => (
    <TableRow
      row={row}
      titleWidth={titleWidth}
      columns={columns}
      offsets={offsets}
      start={start}
      end={end}
      names={names}
      height={heights.row}
      scrollX={scrollX}
      readOnly={readOnly}
      menu={isSheet(definition.database.config) ? "record" : "row"}
      onPrepare={prepare}
      onOpen={open}
      onEdit={edit}
    />
  );
  const askColumn = (property: string) =>
    router.push({
      pathname: "/collection-filter",
      params: { collection: definition.database.id, view: view.id, property },
    });

  useEffect(() => {
    collectionProbeHooks()?.list({
      viewId: view.id,
      isLoading,
      lines: items.map((item) =>
        item.kind === "group" ? `# ${item.group.key}` : (rowAt(item.position)?.title ?? null),
      ),
      columns: columns.map(({ property }) => property.name),
    });
  }, [view.id, items, rowAt, isLoading, columns]);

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
        <FlatList<ListItem | typeof HEADER>
          style={{ width }}
          data={[HEADER, ...items]}
          extraData={[rowAt, start, end]}
          keyExtractor={(item) =>
            item.kind === "columns"
              ? "columns"
              : item.kind === "group"
                ? `g:${JSON.stringify(item.group.key)}`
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
                  view={view}
                  title={definition.properties.find((p) => p.type === "title")?.name ?? "Name"}
                  titleWidth={titleWidth}
                  columns={columns}
                  height={heights.row}
                  scrollX={scrollX}
                  onPress={askColumn}
                />
              );
            if (item.kind === "group")
              return (
                <Animated.View style={still}>
                  <GroupHeader
                    group={item.group}
                    collapsed={item.collapsed}
                    property={grouping}
                    height={heights.group}
                    onToggle={list.toggle}
                    onAdd={takesPages(grouping) ? onAdd : undefined}
                  />
                </Animated.View>
              );
            return rowOf(rowAt(item.position));
          }}
          ListFooterComponent={
            isLoading && items.length === 0 ? (
              <Waiting>
                {grouped ? <WaitingGroup height={heights.group} /> : null}
                {Array.from({ length: WAITING_ROWS }, (_, i) => (
                  <View key={i}>{rowOf(undefined)}</View>
                ))}
              </Waiting>
            ) : (
              <Animated.View style={still}>
                {onAdd && !grouped && !isLoading ? <NewPageRow onPress={() => onAdd()} /> : null}
                {items.length === 0 && !isLoading ? (
                  <EmptyView error={error} search={search} edited={edited} />
                ) : null}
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
  view: DatabaseView;
  title: string;
  titleWidth: number;
  columns: readonly TableColumn[];
  height: number;
  scrollX: Animated.Value;
  onPress: (propertyId: string) => void;
};

function ColumnNames(props: NamesProps) {
  const { view, title, titleWidth, columns, height, scrollX, onPress } = props;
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
      {columns.map(({ property, width }) => {
        const sort = view.config.sorts.find((s) => s.propertyId === property.id);
        const order = sort ? (sort.direction === "asc" ? ", ascending" : ", descending") : "";
        return (
          <Pressable
            key={property.id}
            accessibilityRole="button"
            accessibilityLabel={`${property.name}${order}`}
            accessibilityHint="Sorts or filters by it"
            disabled={property.type === "button"}
            onPress={() => onPress(property.id)}
            style={({ pressed }) => [
              styles.column,
              { width, borderColor: colors.border },
              pressed && { backgroundColor: colors.pressed },
            ]}
          >
            <Icon name={TYPE_SYMBOLS[property.type]} size={13} color={colors.tertiary} />
            <Text numberOfLines={1} style={[styles.name, { color: colors.secondary }]}>
              {property.name}
            </Text>
            {sort ? (
              <Icon
                name={
                  sort.direction === "asc"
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
