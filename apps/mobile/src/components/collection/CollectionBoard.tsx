import type {
  CollectionBoardColumn,
  CollectionCard as CardState,
  CollectionCover,
} from "@lydie/contract/screens";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useEffect, useRef } from "react";
import {
  Animated,
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { BackEdge } from "@/components/collection/BackEdge";
import type { BodyProps } from "@/components/collection/body-props";
import { CardFace, CollectionCard } from "@/components/collection/CollectionCard";
import { EmptyView } from "@/components/collection/EmptyView";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { NewPageRow } from "@/components/collection/NewPageRow";
import { useCardDrag } from "@/components/collection/use-card-drag";
import type { Drag } from "@/components/collection/use-card-drag";
import { Waiting, WaitingBar, WaitingGroup } from "@/components/collection/Waiting";
import type { DropPlace } from "@/core/collection-drag";
import { boardColumn, cardsOnScreen, columnAt } from "@/core/collection-layout";
import type { CardPlace } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

const SIDE = 16;
const GAP = 10;
const CARD_GAP = 8;
const CARD_INSET = 8;

// By card id: where each card of a column is in it.
type Places = Map<string, CardPlace>;

export function CollectionBoard(props: BodyProps<"board">) {
  const { body, viewId, menu, head, dispatch, onScrolled } = props;
  const { width, fontScale } = useWindowDimensions();
  const { colors } = useTheme();
  const { columns, cover, canMove } = body;
  const column = boardColumn(width);
  const step = column + GAP;

  // On iOS the screen starts under the bar, scrolled up by its height.
  const header = useHeaderHeight();
  const scroll = useRef({
    left: 0,
    top: Platform.OS === "ios" ? -header : 0,
    height: 0,
    content: 0,
    boardTop: 0,
  });
  const placed = useRef(new Map<string, Places>());
  // The column in front, then the one at its side.
  const look = () => {
    const { left, top, height, boardTop } = scroll.current;
    const front = Math.max(0, Math.round(left / step));
    const ids = [front, front + 1].flatMap((index) => {
      const column = columns[index];
      const places = column && placed.current.get(column.id);
      if (!places) return [];
      const cards = column.cards.map((card) => card.id);
      return cardsOnScreen(cards, places, top - boardTop, height);
    });
    dispatch({ type: "showCards", ids });
  };
  useEffect(look);
  const onPlaced = (id: string, places: Places) => {
    placed.current.set(id, places);
    look();
  };

  const frame = useRef<View>(null);
  const board = useRef<View>(null);
  const pageScroll = useRef<ScrollView>(null);
  const columnScroll = useRef<FlatList<CollectionBoardColumn>>(null);
  const boardColumns = () =>
    columns.map(({ id, cards }) => ({
      key: id,
      cards: cards.flatMap((card) => {
        const place = placed.current.get(id)?.get(card.id);
        return place ? [{ row: card, ...place }] : [];
      }),
    }));
  const drop = (card: string, from: string, { index, at }: Pick<DropPlace, "index" | "at">) => {
    const to = columns[index];
    if (to) dispatch({ type: "dropCard", card, from, to: to.id, index: at });
  };
  const { drag, position, handlers } = useCardDrag({
    enabled: canMove,
    step,
    gap: CARD_GAP,
    side: SIDE,
    frame,
    board,
    columns: boardColumns,
    left: () => scroll.current.left,
    turn(by) {
      const front = Math.round(scroll.current.left / step) + by;
      if (front < 0 || front >= columns.length) return;
      columnScroll.current?.scrollToOffset({ offset: front * step, animated: true });
    },
    scroll(by) {
      const { top, height, content } = scroll.current;
      const to = Math.min(top + by, Math.max(top, content - height));
      // Under the bar there is nothing to scroll to.
      const next = Math.max(to, Platform.OS === "ios" ? -header : 0);
      if (next !== top) pageScroll.current?.scrollTo({ y: next, animated: false });
    },
    onDrop: ({ row, from, place }: Drag) => drop(row.id, from, place),
  });

  const move = (card: string, from: string) => dispatch({ type: "chooseColumn", card, from });
  useEffect(() => {
    collectionProbeHooks()?.board({
      viewId,
      move: ({ id }, from) => move(id, JSON.stringify(from)),
      drop: ({ id }, from, index, at) => drop(id, JSON.stringify(from), { index, at }),
    });
  });

  return (
    <View ref={frame} collapsable={false} style={styles.board} {...handlers}>
      <ScrollView
        ref={pageScroll}
        onContentSizeChange={(_, height) => {
          scroll.current.content = height;
        }}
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
        {body.phase === "empty" || body.phase === "failed" ? (
          <EmptyView message={body.message} />
        ) : null}
        {body.phase === "loading" ? (
          <Waiting>
            <View style={styles.waiting}>
              {[3, 2].map((count) => (
                <View
                  key={count}
                  style={[styles.column, { width: column, backgroundColor: colors.sunken }]}
                >
                  <WaitingGroup height={headerHeight(fontScale)} inset={12} />
                  <WaitingCards count={count} lines={body.lineCount} cover={cover} />
                </View>
              ))}
            </View>
          </Waiting>
        ) : null}
        <View
          ref={board}
          collapsable={false}
          onLayout={({ nativeEvent }) => {
            scroll.current.boardTop = nativeEvent.layout.y;
            look();
          }}
        >
          <FlatList
            ref={columnScroll}
            horizontal
            data={columns}
            extraData={[body, drag]}
            keyExtractor={({ id }) => id}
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
              dispatch({ type: "showColumns", last: columnAt(nativeEvent.contentOffset.x, step) });
            }}
            renderItem={({ item, index }) => (
              <View style={{ width: step }}>
                <View style={{ width: column }}>
                  <Column
                    column={item}
                    lineCount={body.lineCount}
                    groupName={body.groupName}
                    cover={cover}
                    drop={drag?.place.index === index ? drag.place : null}
                    lifted={drag?.from === item.id ? drag.row.id : null}
                    canMove={canMove}
                    onPlaced={onPlaced}
                    onMove={move}
                    dispatch={dispatch}
                    menu={menu}
                  />
                </View>
              </View>
            )}
          />
          <BackEdge />
        </View>
      </ScrollView>
      {drag ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.lifted,
            {
              width: column - 2 * CARD_INSET,
              transform: [...position.getTranslateTransform(), { rotate: "2deg" }],
            },
          ]}
        >
          <CardFace card={drag.row} cover={cover} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const headerHeight = (fontScale: number) => Math.round(44 * Math.max(1, fontScale));

type ColumnProps = Pick<BodyProps<"board">, "dispatch" | "menu"> & {
  column: CollectionBoardColumn;
  lineCount: number;
  groupName: string;
  cover: CollectionCover | null;
  // Where the card under the finger would land in this column.
  drop: DropPlace | null;
  // The card of this column that is under the finger.
  lifted: string | null;
  canMove: boolean;
  onPlaced: (id: string, places: Places) => void;
  onMove: (card: string, from: string) => void;
};

function Column(props: ColumnProps) {
  const { column, lineCount, groupName, cover, drop, lifted, canMove, onPlaced, onMove } = props;
  const { dispatch, menu } = props;
  const { id, label, color, tinted, count, phase, cards, more } = column;
  const { colors, options, marks } = useTheme();
  const { fontScale } = useWindowDimensions();
  useEffect(() => {
    if (phase === "ready")
      collectionProbeHooks()?.column({ key: JSON.parse(id) as string | null, rows: cards });
  }, [id, cards, phase]);
  const places = useRef<Places>(new Map());
  const header = headerHeight(fontScale);
  const add = () => dispatch({ type: "newPage", section: id });
  const regroup = {
    // "Move to…" is the page's own, to another place in the tree.
    title: `Change ${groupName}…`,
    icon: "rectangle.split.3x1" as const,
    onPress: (card: CardState) => onMove(card.id, id),
  };
  return (
    <View
      style={[
        styles.column,
        { backgroundColor: tinted && color ? options[color].fill : colors.sunken },
      ]}
    >
      <GroupHeader
        group={column}
        collapsed={false}
        height={header}
        inset={12}
        onAdd={canMove ? add : undefined}
      />
      <View style={styles.cards}>
        {cards.map((card) => (
          <View
            key={card.id}
            style={card.id === lifted && styles.away}
            onLayout={({ nativeEvent: { layout } }) => {
              places.current.set(card.id, { y: header + layout.y, height: layout.height });
              onPlaced(id, places.current);
            }}
          >
            <CollectionCard
              card={card}
              cover={cover}
              menu={menu}
              dispatch={dispatch}
              regroup={canMove ? regroup : undefined}
            />
          </View>
        ))}
      </View>
      {drop ? (
        // In the gap, so no card moves while one is dragged.
        <View
          pointerEvents="none"
          style={[styles.line, { top: (drop.line ?? header + 2) - 1, backgroundColor: marks.blue }]}
        />
      ) : null}
      {phase === "loading" ? (
        <Waiting>
          <WaitingCards count={Math.min(3, count)} lines={lineCount} cover={cover} />
        </Waiting>
      ) : null}
      {more > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Show more in ${label}`}
          onPress={() => dispatch({ type: "showMore", column: id })}
          style={styles.more}
        >
          <Text style={[styles.moreText, { color: colors.text }]}>Show more ({more})</Text>
        </Pressable>
      ) : null}
      {canMove ? <NewPageRow label={`New page in ${label}`} inset={14} onPress={add} /> : null}
    </View>
  );
}

// About as tall as a card with that many properties: a value can be empty, or take two lines.
type WaitingCardsProps = { count: number; lines: number; cover: CollectionCover | null };

function WaitingCards({ count, lines, cover }: WaitingCardsProps) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const height = (cover?.height ?? 0) + Math.round(22 + (21 + 24 * Math.min(2, lines)) * fontScale);
  return (
    <View style={styles.cards}>
      {Array.from({ length: count }, (_, i) => (
        <View
          key={i}
          style={[
            styles.card,
            {
              height,
              paddingTop: 15 + (cover?.height ?? 0),
              backgroundColor: colors.raised,
              borderColor: colors.border,
            },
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
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  board: { flex: 1 },
  lifted: {
    position: "absolute",
    top: 0,
    left: 0,
    borderRadius: 10,
    shadowColor: "#000000",
    shadowOpacity: 0.22,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  away: { opacity: 0.35 },
  line: { position: "absolute", left: 12, right: 12, height: 2, borderRadius: 1 },
  content: { paddingBottom: 120 },
  columns: { paddingHorizontal: SIDE, alignItems: "flex-start" },
  column: { borderRadius: 14, overflow: "hidden", paddingBottom: 6 },
  cards: { gap: CARD_GAP, paddingHorizontal: CARD_INSET },
  more: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14 },
  moreText: { fontSize: 15, fontWeight: "500" },
});
