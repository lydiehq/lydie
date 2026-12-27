import type { HomePage, HomeScreen } from "@lydie/contract/screens";
import { useHeaderHeight } from "expo-router/react-navigation";
import { createContext, use } from "react";
import type { ReactElement } from "react";
import { Animated, FlatList, Platform, StyleSheet, View } from "react-native";
import type { CellRendererProps } from "react-native";

import { JumpBackIn } from "@/components/JumpBackIn";
import { PageRow } from "@/components/PageRow";
import { ROW } from "@/components/RowSurface";
import { EmptySection, SectionHeader, ShowMore } from "@/components/SectionHeader";
import { closeSwipedRow } from "@/components/SwipeRow";
import { useTreeDrag } from "@/components/use-tree-drag";
import type { TreeDrag } from "@/components/use-tree-drag";
import type { HomeItem } from "@/core/home";
import type { Spot } from "@/core/tree-drag";
import { useTheme } from "@/theme";

type Props = {
  items: readonly HomeItem[];
  dispatch: HomeScreen["dispatch"];
  // The list has its rows on screen, or has changed them.
  onDrawn: () => void;
  header: ReactElement | null;
  footer: ReactElement | null;
  empty: ReactElement | null;
};

// Home's list, whose pages can be dragged to another place.
export function TreeList({ items, dispatch, onDrawn, header, footer, empty }: Props) {
  const bar = useHeaderHeight();
  const { drag, position, handlers, list, frame, top, onCell, onContent } = useTreeDrag({
    items,
    dispatch,
    header: Platform.OS === "ios" ? bar : 0,
  });
  const { colors } = useTheme();
  const prepare = (page: string) => dispatch({ type: "pressPage", page });
  const open = (page: string) => dispatch({ type: "openPage", page });
  const toggle = (page: string) => dispatch({ type: "togglePage", page });
  const step = (page: string, by: -1 | 1) =>
    dispatch({ type: "stepPage", page, by: by < 0 ? "up" : "down" });

  return (
    <>
      <CellContext value={{ handlers, onCell }}>
        <FlatList
          ref={list}
          data={items}
          extraData={drag}
          keyExtractor={(item) => item.key}
          CellRendererComponent={Cell}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.list}
          onScrollBeginDrag={closeSwipedRow}
          onLayout={onDrawn}
          onContentSizeChange={(_, height) => {
            onContent(height);
            onDrawn();
          }}
          renderItem={({ item }) => (
            <>
              {item.kind === "section" ? (
                <SectionHeader
                  section={item.of}
                  onToggle={(section) => dispatch({ type: "toggleSection", section })}
                  onAdd={
                    item.of.canAdd ? (section) => dispatch({ type: "newPage", section }) : undefined
                  }
                />
              ) : item.kind === "empty" ? (
                <EmptySection message={item.message} />
              ) : item.kind === "more" ? (
                <ShowMore
                  depth={item.depth}
                  onPress={() => dispatch({ type: "showMore", entry: item.key })}
                />
              ) : item.kind === "jump" ? (
                <JumpBackIn rows={item.rows} onPrepare={prepare} onOpen={open} />
              ) : (
                <PageRow
                  page={item.row.entry}
                  depth={item.row.depth}
                  collection={isCollection(item.row.entry)}
                  expanded={item.row.entry.expanded ?? undefined}
                  onToggle={toggle}
                  onPrepare={prepare}
                  onOpen={open}
                  // A favorite stands here too, but its place is in the tree.
                  onStep={item.key === item.row.id ? step : undefined}
                  away={item.key === item.row.id && drag?.moving.has(item.row.id)}
                  into={
                    drag?.drop?.mark.kind === "into" &&
                    drag.drop.mark.id === item.row.id &&
                    item.key === item.row.id
                  }
                  menu={item.row.entry.page}
                  swipes
                />
              )}
              <DropLine drag={drag} at={item.key} />
            </>
          )}
          ListHeaderComponent={
            <View ref={top} collapsable={false}>
              {header}
            </View>
          }
          ListFooterComponent={footer}
          ListEmptyComponent={empty}
        />
      </CellContext>
      <View
        ref={frame}
        collapsable={false}
        pointerEvents="none"
        accessibilityElementsHidden
        style={StyleSheet.absoluteFill}
      >
        {drag ? (
          <Animated.View
            style={[
              styles.lifted,
              {
                backgroundColor: colors.elevated,
                boxShadow: colors.floating,
                transform: position.getTranslateTransform(),
              },
            ]}
          >
            <PageRow
              page={drag.row.entry}
              collection={isCollection(drag.row.entry)}
              onPrepare={nothing}
              onOpen={nothing}
              spaced={false}
              ground={colors.elevated}
            />
          </Animated.View>
        ) : null}
      </View>
    </>
  );
}

const nothing = () => {};
const isCollection = ({ page }: HomePage) => page === "collection";

type Shared = {
  handlers: ReturnType<typeof useTreeDrag>["handlers"];
  onCell: (key: string, spot: Spot) => void;
};
const CellContext = createContext<Shared | null>(null);

// The list's own cell, which knows its place and takes the touch for a drag.
function Cell({ cellKey, item: _, index: __, onLayout, ...cell }: CellRendererProps<HomeItem>) {
  const shared = use(CellContext);
  return (
    <View
      {...cell}
      {...shared?.handlers}
      onLayout={(event) => {
        const { y, height } = event.nativeEvent.layout;
        shared?.onCell(cellKey, { y, height });
        onLayout?.(event);
      }}
    />
  );
}

// Between two rows, as deep as the page will stand.
function DropLine({ drag, at }: { drag: TreeDrag | null; at: string }) {
  const { colors } = useTheme();
  const mark = drag?.drop?.mark;
  if (mark?.kind !== "line" || mark.key !== at) return null;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.line,
        mark.edge === "top" ? styles.above : styles.below,
        {
          left: ROW.pad + Math.min(mark.depth, ROW.deepest) * ROW.indent,
          backgroundColor: colors.text,
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: ROW.inset, paddingBottom: 24 },
  lifted: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 280,
    borderRadius: ROW.radius,
    // How deep the line under it begins says where the page goes.
    opacity: 0.8,
    borderCurve: "continuous",
  },
  line: { position: "absolute", right: ROW.pad, height: 3, borderRadius: 2 },
  above: { top: -2.5 },
  below: { bottom: -0.5 },
});
