import type { DatabaseDefinition, DatabaseView, GroupKey } from "@lydie/contract";
import { isSheet } from "@lydie/contract";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { FlatList, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { CollectionRow } from "@/components/collection/CollectionRow";
import { GroupHeader } from "@/components/collection/GroupHeader";
import { useOpenPage } from "@/components/use-open-page";
import { listProperties, takesPages } from "@/core/collection";
import { useCollectionList, useNames } from "@/core/collection-hooks";
import { itemsOnScreen, listHeights, listOffsets } from "@/core/collection-layout";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useTheme } from "@/theme";

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  head: ReactNode;
  search: string;
  // Makes a page in a group; left out where nothing can be made.
  onAdd?: (group: GroupKey) => void;
  onScrolled: (offset: number) => void;
};

export function CollectionList({ definition, view, head, search, onAdd, onScrolled }: Props) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { prepare, open } = useOpenPage();
  const names = useNames();
  const [headHeight, setHeadHeight] = useState(0);
  // Where the list is scrolled to and how tall it is.
  const screen = useRef({ top: 0, height: 0 });

  const { list, items, rowAt, isLoading, error } = useCollectionList(definition, view, search);

  const properties = listProperties(definition, view);
  const grouping = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const heights = listHeights(fontScale, properties.length > 0);
  const offsets = listOffsets(items, heights);

  const look = () => {
    const { top, height } = screen.current;
    const { start, end } = itemsOnScreen(offsets, top - headHeight, height);
    list.show(start, end);
  };
  useEffect(look);

  useEffect(() => {
    collectionProbeHooks()?.list({
      viewId: view.id,
      isLoading,
      lines: items.map((item) =>
        item.kind === "group" ? `# ${item.group.key}` : (rowAt(item.position)?.title ?? null),
      ),
    });
  }, [view.id, items, rowAt, isLoading]);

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
        screen.current.height = nativeEvent.layout.height;
        look();
      }}
      onScroll={({ nativeEvent: { contentOffset, contentInset } }) => {
        screen.current.top = contentOffset.y;
        look();
        onScrolled(contentOffset.y + contentInset.top);
      }}
      ListHeaderComponent={
        <View onLayout={({ nativeEvent }) => setHeadHeight(nativeEvent.layout.height)}>
          {head}
          {view.type === "calendar" || view.type === "chart" ? (
            <Text style={[styles.note, { color: colors.secondary }]}>
              {view.type === "calendar" ? "Calendars" : "Charts"} show as a list on the phone
            </Text>
          ) : null}
        </View>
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
          <CollectionRow
            row={rowAt(item.position)}
            properties={properties}
            names={names}
            height={heights.row}
            onPrepare={prepare}
            onOpen={open}
            menu={isSheet(definition.database.config) ? "record" : "row"}
          />
        )
      }
      ListEmptyComponent={
        isLoading ? null : (
          <Text style={[styles.empty, { color: colors.secondary }]}>
            {error
              ? `This view could not be read. ${error.message}`
              : search
                ? `No pages match “${search}”`
                : "No pages in this view"}
          </Text>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 48 },
  note: { fontSize: 13, paddingHorizontal: 20, paddingBottom: 8 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
