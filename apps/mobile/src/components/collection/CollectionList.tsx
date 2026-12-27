import type { DatabaseDefinition, DatabaseView, GroupKey, ViewRow } from "@lydie/contract";
import { isSheet } from "@lydie/contract";
import { useEffect } from "react";
import type { ReactNode } from "react";
import { FlatList, StyleSheet, useWindowDimensions, View } from "react-native";

import { CollectionRow } from "@/components/collection/CollectionRow";
import { EmptyView } from "@/components/collection/EmptyView";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { NewPageRow } from "@/components/collection/NewPageRow";
import { usePrefetchRows } from "@/components/collection/use-prefetch-rows";
import { useRowsOnScreen } from "@/components/collection/use-rows-on-screen";
import { Waiting, WaitingGroup } from "@/components/collection/Waiting";
import { useOpenPage } from "@/components/use-open-page";
import { listProperties, takesPages } from "@/core/collection";
import { useCollectionList, useNames } from "@/core/collection-hooks";
import { listHeights } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { leadingCheck } from "@/core/collection-row";

const WAITING_ROWS = 8;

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

export function CollectionList(props: Props) {
  const { definition, view, edited, head, search, readOnly, onAdd, onScrolled } = props;
  const { fontScale } = useWindowDimensions();
  const { prepare, open } = useOpenPage();
  const names = useNames();

  const { list, items, rowAt, isLoading, error } = useCollectionList(definition, view, search);

  const { check, rest: properties } = leadingCheck(listProperties(definition, view));
  const grouping = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const heights = listHeights(fontScale, properties.length > 0);
  const { offsets, headHeight, setHeadHeight, onHeight, onTop } = useRowsOnScreen(
    list,
    { items, rowAt },
    heights,
    usePrefetchRows(definition),
  );

  useEffect(() => {
    collectionProbeHooks()?.list({
      viewId: view.id,
      isLoading,
      lines: items.map((item) =>
        item.kind === "group" ? `# ${item.group.key}` : (rowAt(item.position)?.title ?? null),
      ),
    });
  }, [view.id, items, rowAt, isLoading]);

  const rowOf = (row: ViewRow | undefined) => (
    <CollectionRow
      row={row}
      check={check}
      properties={properties}
      names={names}
      height={heights.row}
      readOnly={readOnly}
      onPrepare={prepare}
      onOpen={open}
      menu={isSheet(definition.database.config) ? "record" : "row"}
    />
  );

  return (
    <FlatList
      data={items}
      extraData={rowAt}
      keyExtractor={(item) =>
        item.kind === "group" ? `g:${JSON.stringify(item.group.key)}` : String(item.position)
      }
      getItemLayout={(_, index) => ({
        index,
        length: (offsets[index + 1] ?? 0) - (offsets[index] ?? 0),
        offset: headHeight + (offsets[index] ?? 0),
      })}
      // Two screens either side; the rows read reach further than that.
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
            group={item.group}
            collapsed={item.collapsed}
            property={grouping}
            height={heights.group}
            onToggle={list.toggle}
            onAdd={takesPages(grouping) ? onAdd : undefined}
          />
        ) : (
          rowOf(rowAt(item.position))
        )
      }
      ListEmptyComponent={
        isLoading ? (
          <Waiting>
            {view.config.groupBy ? <WaitingGroup height={heights.group} /> : null}
            {Array.from({ length: WAITING_ROWS }, (_, i) => (
              <View key={i}>{rowOf(undefined)}</View>
            ))}
          </Waiting>
        ) : (
          <EmptyView error={error} search={search} edited={edited} />
        )
      }
      ListFooterComponent={
        onAdd && !view.config.groupBy && !isLoading ? <NewPageRow onPress={() => onAdd()} /> : null
      }
    />
  );
}

const styles = StyleSheet.create({ content: { paddingBottom: 96 } });
