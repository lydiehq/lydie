import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupKey,
  ViewGroup,
  ViewRow,
} from "@lydie/contract";
import { isSheet } from "@lydie/contract";
import type { ViewParams } from "@lydie/contract/collection";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { FlatList, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { CollectionRow } from "@/components/collection/CollectionRow";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { useOpenPage } from "@/components/use-open-page";
import { listParams, listProperties, takesPages } from "@/core/collection";
import { useAsking, useNames, useViewWindow } from "@/core/collection-hooks";
import { listHeights } from "@/core/collection-layout";
import type { ListHeights } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import type { Names } from "@/core/collection-row";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

// The next column shows at the edge, so it is clear there is one.
const COLUMN = 0.88;
const PAGE = 100;
// The most one query returns.
const MOST = 1000;

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  head: ReactNode;
  search: string;
  readOnly: boolean;
  onAdd?: (group: GroupKey) => void;
};

export function CollectionBoard({ definition, view, head, search, readOnly, onAdd }: Props) {
  const { width, fontScale } = useWindowDimensions();
  const { colors } = useTheme();
  const router = useRouter();
  // On iOS the screen goes under the bar, and only one scroll view could be inset for it by itself.
  const header = useHeaderHeight();
  const top = Platform.OS === "ios" ? header : 0;
  const names = useNames();
  const [column, setColumn] = useState(0);
  const params = listParams(definition, view, useAsking(), search);
  const { groups, isLoading, error } = useViewWindow({
    ...params,
    window: { offset: 0, limit: 0 },
  });
  const properties = listProperties(definition, view);
  const grouping = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const movable = !readOnly && takesPages(grouping);
  const step = Math.round(width * COLUMN);

  const move = (row: ViewRow, from: GroupKey) => {
    void Haptics.selectionAsync();
    router.push({
      pathname: "/move",
      params: {
        collection: definition.database.id,
        view: view.id,
        row: row.id,
        from: JSON.stringify(from),
      },
    });
  };
  useEffect(() => {
    collectionProbeHooks()?.board({ viewId: view.id, move });
  });

  return (
    <View style={[styles.board, { paddingTop: top }]}>
      {head}
      <FlatList
        horizontal
        data={groups}
        // Which columns are read; the rest are drawn from it.
        extraData={column}
        keyExtractor={(group) => JSON.stringify(group.key)}
        getItemLayout={(_, index) => ({ index, length: step, offset: step * index })}
        snapToInterval={step}
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingRight: width - step }}
        scrollEventThrottle={32}
        onScroll={({ nativeEvent }) =>
          setColumn(Math.max(0, Math.round(nativeEvent.contentOffset.x / step)))
        }
        style={styles.columns}
        renderItem={({ item, index }) => (
          <View style={{ width: step }}>
            {Math.abs(index - column) <= 1 ? (
              <Column
                group={item}
                params={params}
                property={grouping}
                properties={properties}
                names={names}
                heights={listHeights(fontScale, properties.length > 0)}
                onAdd={movable ? onAdd : undefined}
                onMove={movable ? move : undefined}
                menu={isSheet(definition.database.config) ? "record" : "row"}
              />
            ) : null}
          </View>
        )}
        ListEmptyComponent={
          isLoading ? null : (
            <Text style={[styles.empty, { width, color: colors.secondary }]}>
              {error ? `This view could not be read. ${error.message}` : "No groups to show"}
            </Text>
          )
        }
      />
    </View>
  );
}

type ColumnProps = {
  group: ViewGroup;
  params: ViewParams;
  property: DatabaseProperty | undefined;
  properties: readonly DatabaseProperty[];
  names: Names;
  heights: ListHeights;
  onAdd?: (group: GroupKey) => void;
  onMove?: (row: ViewRow, from: GroupKey) => void;
  menu: PageKind;
};

function Column({
  group,
  params,
  property,
  properties,
  names,
  heights,
  onAdd,
  onMove,
  menu,
}: ColumnProps) {
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const [limit, setLimit] = useState(PAGE);
  const { key } = group;
  const { rows, isLoading } = useViewWindow({
    ...params,
    window: { offset: 0, limit, group: key },
  });
  useEffect(() => {
    if (!isLoading) collectionProbeHooks()?.column({ key, rows });
  }, [key, rows, isLoading]);
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.id}
      windowSize={5}
      contentContainerStyle={styles.rows}
      onEndReached={() => {
        if (rows.length >= limit) setLimit(Math.min(MOST, limit + PAGE));
      }}
      ListHeaderComponent={
        <GroupHeader
          group={group}
          collapsed={false}
          property={property}
          height={heights.group}
          onAdd={onAdd}
        />
      }
      renderItem={({ item }) => (
        <CollectionRow
          row={item}
          properties={properties}
          names={names}
          height={heights.row}
          onPrepare={prepare}
          onOpen={open}
          menu={menu}
          regroup={
            onMove && property
              ? {
                  // "Move to…" is the page's own, to another place in the tree.
                  title: `Change ${property.name}…`,
                  icon: "rectangle.split.3x1",
                  onPress: (row) => onMove(row, key),
                }
              : undefined
          }
        />
      )}
      ListEmptyComponent={
        isLoading ? null : (
          <Text style={[styles.empty, { color: colors.secondary }]}>No pages here</Text>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  board: { flex: 1 },
  columns: { flex: 1 },
  rows: { paddingBottom: 96 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 32, paddingHorizontal: 20 },
});
