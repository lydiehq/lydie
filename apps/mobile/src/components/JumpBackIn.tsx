import { memo, useEffect, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions } from "react-native";

import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import { ROW } from "@/components/RowSurface";
import type { TreeRow } from "@/core/page-tree";
import { useTheme } from "@/theme";

type Props = {
  rows: readonly TreeRow[];
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export function JumpBackIn({ rows, onPrepare, onOpen }: Props) {
  const list = useRef<ScrollView>(null);
  const first = rows[0]?.id;
  useEffect(() => {
    list.current?.scrollTo({ x: 0, animated: false });
  }, [first]);
  return (
    <ScrollView
      ref={list}
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.strip}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}
    >
      {rows.map((row) => (
        <Card key={row.id} row={row} onPrepare={onPrepare} onOpen={onOpen} />
      ))}
    </ScrollView>
  );
}

type CardProps = Omit<Props, "rows"> & { row: TreeRow };

const Card = memo(function Card({ row, onPrepare, onOpen }: CardProps) {
  return (
    <PageMenu page={row.page} kind={row.kind}>
      {(onHold) => (
        <Face
          row={row}
          onOpen={onOpen}
          onPrepare={(id) => {
            onHold();
            onPrepare(id);
          }}
        />
      )}
    </PageMenu>
  );
});

function Face({ row, onPrepare, onOpen }: CardProps) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { page, collection } = row;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={page.title}
      onPressIn={() => onPrepare(page.id)}
      onPress={() => onOpen(page.id)}
      style={({ pressed }) => [
        styles.card,
        {
          width: Math.round(132 * Math.min(fontScale, 1.8)),
          borderColor: colors.outline,
          // A held card is lifted off the list and needs its own ground.
          backgroundColor: pressed ? colors.rowPressed : colors.surface,
        },
      ]}
    >
      <PageMark properties={page.properties} collection={collection} size={22} />
      <Text numberOfLines={2} style={[styles.title, { color: colors.text }]}>
        {page.title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Past the list's padding: the cards go off at the screen's edge.
  strip: { marginHorizontal: -ROW.inset },
  list: { paddingHorizontal: ROW.inset + ROW.pad, paddingBottom: 4, gap: 10 },
  card: {
    flexGrow: 1,
    minHeight: 92,
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 8,
    padding: 12,
    borderRadius: ROW.radius,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 15, lineHeight: 19, fontWeight: "500" },
});
