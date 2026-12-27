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
import { useEffect, useRef, useState } from "react";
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
import { usePrefetchRows } from "@/components/collection/use-prefetch-rows";
import { Waiting, WaitingBar, WaitingGroup } from "@/components/collection/Waiting";
import { useOpenPage } from "@/components/use-open-page";
import { listParams, listProperties, takesPages } from "@/core/collection";
import { useAsking, useNames, useViewWindow } from "@/core/collection-hooks";
import { boardColumn, cardsOnScreen, columnAt } from "@/core/collection-layout";
import type { CardPlace } from "@/core/collection-layout";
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
  const { width, fontScale } = useWindowDimensions();
  const { colors } = useTheme();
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

  const onRows = usePrefetchRows(definition);
  const scroll = useRef({ left: 0, top: 0, height: 0, boardTop: 0 });
  const cards = useRef(new Map<number, Cards>());
  // The column in front, then the one at its side.
  const look = () => {
    const { left, top, height, boardTop } = scroll.current;
    const front = Math.max(0, Math.round(left / step));
    onRows(
      [front, front + 1].flatMap((index) => {
        const column = cards.current.get(index);
        return column ? cardsOnScreen(column.ids, column.places, top - boardTop, height) : [];
      }),
    );
  };
  const onCards = (index: number, column: Cards) => {
    cards.current.set(index, column);
    look();
  };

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
      onLayout={({ nativeEvent }) => {
        scroll.current.height = nativeEvent.layout.height;
        look();
      }}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) => {
        scroll.current.top = contentOffset.y;
        look();
        onScrolled(contentOffset.y + contentInset.top);
      }}
    >
      {head}
      {groups.length === 0 && !isLoading ? (
        <EmptyView error={error} search={search} edited={edited} />
      ) : null}
      {groups.length === 0 && isLoading ? (
        <Waiting>
          <View style={styles.waiting}>
            {[3, 2].map((count) => (
              <View
                key={count}
                style={[styles.column, { width: column, backgroundColor: colors.sunken }]}
              >
                <WaitingGroup height={headerHeight(fontScale)} inset={12} />
                <WaitingCards count={count} lines={properties.length} />
              </View>
            ))}
          </View>
        </Waiting>
      ) : null}
      <FlatList
        horizontal
        onLayout={({ nativeEvent }) => {
          scroll.current.boardTop = nativeEvent.layout.y;
          look();
        }}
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
          scroll.current.left = nativeEvent.contentOffset.x;
          look();
          const next = columnAt(nativeEvent.contentOffset.x, step) + 1;
          setReached((now) => Math.max(now, next));
        }}
        renderItem={({ item, index }) => (
          <View style={{ width: step }}>
            <View style={{ width: column }}>
              <Column
                group={item}
                index={index}
                read={index <= reached}
                params={params}
                property={grouping}
                properties={properties}
                names={names}
                tinted={view.config.layout.colorColumns === true}
                onCards={onCards}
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

// A column's pages, and where their cards are in it.
type Cards = { ids: readonly string[]; places: Map<string, CardPlace> };

const headerHeight = (fontScale: number) => Math.round(44 * Math.max(1, fontScale));

type ColumnProps = {
  group: ViewGroup;
  index: number;
  onCards: (index: number, cards: Cards) => void;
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
  const { group, index, read, params, property, properties, names, tinted } = props;
  const { onCards, onAdd, onMove, menu } = props;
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
  const places = useRef(new Map<string, CardPlace>());
  const header = headerHeight(fontScale);
  const report = () => onCards(index, { ids: rows.map((row) => row.id), places: places.current });
  useEffect(report);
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
        height={header}
        inset={12}
        onAdd={onAdd}
      />
      <View style={styles.cards}>
        {rows.map((row) => (
          <View
            key={row.id}
            onLayout={({ nativeEvent: { layout } }) => {
              places.current.set(row.id, { y: header + layout.y, height: layout.height });
              report();
            }}
          >
            <CollectionCard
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
          </View>
        ))}
      </View>
      {rows.length === 0 && isLoading && read && count > 0 ? (
        <Waiting>
          <WaitingCards count={Math.min(3, count)} lines={properties.length} />
        </Waiting>
      ) : null}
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

// About as tall as a card with that many properties: a value can be empty, or take two lines.
function WaitingCards({ count, lines }: { count: number; lines: number }) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const height = Math.round(22 + (21 + 24 * Math.min(2, lines)) * fontScale);
  return (
    <View style={styles.cards}>
      {Array.from({ length: count }, (_, i) => (
        <View
          key={i}
          style={[
            styles.card,
            { height, backgroundColor: colors.raised, borderColor: colors.border },
          ]}
        >
          <WaitingBar width={i % 2 ? "50%" : "70%"} />
          {lines > 0 ? <WaitingBar width="35%" height={10} /> : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  waiting: { flexDirection: "row", alignItems: "flex-start", gap: GAP, paddingLeft: SIDE },
  card: {
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 15,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  content: { paddingBottom: 120 },
  columns: { paddingHorizontal: SIDE, alignItems: "flex-start" },
  column: { borderRadius: 14, overflow: "hidden", paddingBottom: 6 },
  cards: { gap: 8, paddingHorizontal: 8 },
  more: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14 },
  moreText: { fontSize: 15, fontWeight: "500" },
});
