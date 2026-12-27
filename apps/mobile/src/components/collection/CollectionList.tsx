import { itemsOf } from "@lydie/contract/screens";
import type { CollectionRow as Row } from "@lydie/contract/screens";
import { useEffect } from "react";
import { FlatList, StyleSheet, useWindowDimensions, View } from "react-native";

import type { BodyProps } from "@/components/collection/body-props";
import { CollectionRow } from "@/components/collection/CollectionRow";
import { EmptyView } from "@/components/collection/EmptyView";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { NewPageRow } from "@/components/collection/NewPageRow";
import { useRowsOnScreen } from "@/components/collection/use-rows-on-screen";
import { Waiting, WaitingGroup } from "@/components/collection/Waiting";
import { listHeights } from "@/core/collection-layout";
import { collectionProbeHooks, probeLines } from "@/core/collection-probe-hooks";

const WAITING_ROWS = 8;

export function CollectionList(props: BodyProps<"list">) {
  const { body, viewId, canEdit, menu, head, dispatch, onScrolled } = props;
  const { fontScale } = useWindowDimensions();
  const { grouped, total, sections } = body;
  const items = itemsOf({ grouped, total, sections });
  const rows = new Map(body.rows.map((row) => [row.position, row]));
  const heights = listHeights(fontScale, body.hasValues);
  const { offsets, headHeight, setHeadHeight, onHeight, onTop } = useRowsOnScreen(
    dispatch,
    items,
    heights,
  );

  useEffect(() => {
    collectionProbeHooks()?.list({
      viewId,
      isLoading: body.phase === "loading",
      lines: probeLines(body),
    });
  }, [viewId, body]);

  const rowOf = (row: Row | undefined) => (
    <CollectionRow
      row={row}
      check={body.check}
      hasValues={body.hasValues}
      height={heights.row}
      canEdit={canEdit}
      dispatch={dispatch}
      menu={menu}
    />
  );

  return (
    <FlatList
      data={items}
      extraData={body}
      keyExtractor={(item) =>
        item.kind === "group" ? `g:${item.section.id}` : String(item.position)
      }
      getItemLayout={(_, index) => ({
        index,
        length: (offsets[index + 1] ?? 0) - (offsets[index] ?? 0),
        offset: headHeight + (offsets[index] ?? 0),
      })}
      windowSize={5}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEventThrottle={16}
      onLayout={({ nativeEvent }) => {
        onHeight(nativeEvent.layout.height);
      }}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) => {
        onTop(contentOffset.y);
        onScrolled(contentOffset.y + contentInset.top);
      }}
      ListHeaderComponent={
        <View onLayout={({ nativeEvent }) => setHeadHeight(nativeEvent.layout.height)}>{head}</View>
      }
      renderItem={({ item }) =>
        item.kind === "group" ? (
          <GroupHeader
            group={item.section}
            collapsed={item.section.collapsed}
            height={heights.group}
            onToggle={(section) => dispatch({ type: "toggleSection", section })}
            onAdd={
              body.canAddToSection ? (section) => dispatch({ type: "newPage", section }) : undefined
            }
          />
        ) : (
          rowOf(rows.get(item.position))
        )
      }
      ListEmptyComponent={
        body.phase === "loading" ? (
          <Waiting>
            {body.grouped ? <WaitingGroup height={heights.group} /> : null}
            {Array.from({ length: WAITING_ROWS }, (_, i) => (
              <View key={i}>{rowOf(undefined)}</View>
            ))}
          </Waiting>
        ) : (
          <EmptyView message={body.message} />
        )
      }
      ListFooterComponent={
        body.canAdd ? <NewPageRow onPress={() => dispatch({ type: "newPage" })} /> : null
      }
    />
  );
}

const styles = StyleSheet.create({ content: { paddingBottom: 96 } });
