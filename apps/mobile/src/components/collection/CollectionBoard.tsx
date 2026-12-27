import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupKey,
  ViewGroup,
  ViewRow,
} from "@lydie/contract";
import { isSheet } from "@lydie/contract";
import { groupLabel, optionFor } from "@lydie/contract/collection";
import type { ViewParams } from "@lydie/contract/collection";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { CollectionCard } from "@/components/collection/CollectionCard";
import { EmptyView } from "@/components/collection/EmptyView";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { NewPageRow } from "@/components/collection/NewPageRow";
import { useOpenPage } from "@/components/use-open-page";
import { listParams, listProperties, takesPages } from "@/core/collection";
import { useAsking, useNames, useViewWindow } from "@/core/collection-hooks";
import { boardColumn, columnAt } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import type { Names } from "@/core/collection-row";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

const SIDE = 16;
const GAP = 10;
// Cards are drawn all at once, since the page scrolls as one: so many, then as many more.
const PAGE = 25;
// The most one query returns.
const MOST = 1000;

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  edited: boolean;
  head: ReactNode;
  search: string;
  readOnly: boolean;
  onAdd?: (group?: GroupKey) => void;
  onScrolled: (offset: number) => void;
};

export function CollectionBoard(props: Props) {
  const { definition, view, edited, head, search, readOnly, onAdd, onScrolled } = props;
  const { width } = useWindowDimensions();
  const router = useRouter();
  const names = useNames();
  // The columns reached so far, and the one after: these are read, and stay, so the page does not
  // get shorter under someone who swipes back.
  const [reached, setReached] = useState(1);
  const params = listParams(definition, view, useAsking(), search);
  const { groups, isLoading, error } = useViewWindow({
    ...params,
    window: { offset: 0, limit: 0 },
  });
  const properties = listProperties(definition, view);
  const grouping = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const movable = !readOnly && takesPages(grouping);
  const column = boardColumn(width);
  const step = column + GAP;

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
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEventThrottle={16}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) =>
        onScrolled(contentOffset.y + contentInset.top)
      }
    >
      {head}
      {groups.length === 0 && !isLoading ? (
        <EmptyView error={error} search={search} edited={edited} />
      ) : null}
      <FlatList
        horizontal
        data={groups}
        extraData={reached}
        keyExtractor={(group) => JSON.stringify(group.key)}
        getItemLayout={(_, index) => ({ index, length: step, offset: SIDE + step * index })}
        snapToInterval={step}
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.columns}
        // A column taken out would change the page's height.
        removeClippedSubviews={false}
        windowSize={21}
        scrollEventThrottle={32}
        onScroll={({ nativeEvent }) => {
          const next = columnAt(nativeEvent.contentOffset.x, step) + 1;
          setReached((now) => Math.max(now, next));
        }}
        renderItem={({ item, index }) => (
          <View style={{ width: step }}>
            <View style={{ width: column }}>
              <Column
                group={item}
                read={index <= reached}
                params={params}
                property={grouping}
                properties={properties}
                names={names}
                tinted={view.config.layout.colorColumns === true}
                onAdd={movable ? onAdd : undefined}
                onMove={movable ? move : undefined}
                menu={isSheet(definition.database.config) ? "record" : "row"}
              />
            </View>
          </View>
        )}
      />
    </ScrollView>
  );
}

type ColumnProps = {
  group: ViewGroup;
  read: boolean;
  params: ViewParams;
  property: DatabaseProperty | undefined;
  properties: readonly DatabaseProperty[];
  names: Names;
  // On its option's colour.
  tinted: boolean;
  onAdd?: (group: GroupKey) => void;
  onMove?: (row: ViewRow, from: GroupKey) => void;
  menu: PageKind;
};

function Column(props: ColumnProps) {
  const { group, read, params, property, properties, names, tinted, onAdd, onMove, menu } = props;
  const { colors, options } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { prepare, open } = useOpenPage();
  const [limit, setLimit] = useState(PAGE);
  const { key, count } = group;
  const { rows, isLoading } = useViewWindow(
    read ? { ...params, window: { offset: 0, limit, group: key } } : null,
  );
  useEffect(() => {
    if (!isLoading) collectionProbeHooks()?.column({ key, rows });
  }, [key, rows, isLoading]);
  const option = tinted && property && key !== null ? optionFor(property, key) : null;
  const label = groupLabel(key, property);
  return (
    <View
      style={[
        styles.column,
        { backgroundColor: option ? options[option.color].fill : colors.sunken },
      ]}
    >
      <GroupHeader
        group={group}
        collapsed={false}
        property={property}
        height={Math.round(44 * Math.max(1, fontScale))}
        inset={12}
        onAdd={onAdd}
      />
      <View style={styles.cards}>
        {rows.map((row) => (
          <CollectionCard
            key={row.id}
            row={row}
            properties={properties}
            names={names}
            menu={menu}
            onPrepare={prepare}
            onOpen={open}
            regroup={
              onMove && property
                ? {
                    // "Move to…" is the page's own, to another place in the tree.
                    title: `Change ${property.name}…`,
                    icon: "rectangle.split.3x1",
                    onPress: (moved) => onMove(moved, key),
                  }
                : undefined
            }
          />
        ))}
      </View>
      {rows.length >= limit && limit < Math.min(MOST, count) ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Show more in ${label}`}
          onPress={() => setLimit(Math.min(MOST, limit + PAGE))}
          style={styles.more}
        >
          <Text style={[styles.moreText, { color: colors.text }]}>
            Show more ({count - rows.length})
          </Text>
        </Pressable>
      ) : null}
      {onAdd ? (
        <NewPageRow label={`New page in ${label}`} inset={14} onPress={() => onAdd(key)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 120 },
  columns: { paddingHorizontal: SIDE, alignItems: "flex-start" },
  column: { borderRadius: 14, overflow: "hidden", paddingBottom: 6 },
  cards: { gap: 8, paddingHorizontal: 8 },
  more: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14 },
  moreText: { fontSize: 15, fontWeight: "500" },
});
