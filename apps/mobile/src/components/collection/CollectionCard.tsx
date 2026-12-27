import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { memo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { CardImage } from "@/components/collection/CardImage";
import { ValueParts } from "@/components/collection/ValueParts";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import type { ExtraAction } from "@/components/PageMenu";
import type { CardCover } from "@/core/collection-cover";
import { rowValues } from "@/core/collection-row";
import type { Names } from "@/core/collection-row";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type FaceProps = {
  row: ViewRow;
  properties: readonly DatabaseProperty[];
  names: Names;
  cover: CardCover | null;
};

type Props = FaceProps & {
  menu: PageKind;
  // Puts the card in another column: in its menu, or where there is none, what a long hold does.
  regroup?: Omit<ExtraAction, "onPress"> & { onPress: (row: ViewRow) => void };
  onPrepare: (id: string) => void;
  onOpen: (id: string) => void;
};

export const CollectionCard = memo(function CollectionCard(props: Props) {
  const { row, properties, names, cover, menu, regroup, onPrepare, onOpen } = props;
  const values = rowValues(properties, row, names).map((value) => value.text);
  const label = [row.title, ...values].join(", ");
  const extra = regroup ? { ...regroup, onPress: () => regroup.onPress(row) } : undefined;
  return (
    <PageMenu page={row} kind={menu} label={label} extra={extra}>
      {(onHold) => (
        <Card
          face={{ row, properties, names, cover }}
          label={label}
          onLongPress={Platform.OS === "ios" ? undefined : extra?.onPress}
          onPrepare={() => {
            onHold();
            onPrepare(row.id);
          }}
          onOpen={() => onOpen(row.id)}
        />
      )}
    </PageMenu>
  );
});

type CardProps = {
  face: FaceProps;
  label: string;
  onLongPress?: () => void;
  onPrepare: () => void;
  onOpen: () => void;
};

// Ignores what the menu's link hands its child, which would replace the pressed style.
function Card({ face, label, onLongPress, onPrepare, onOpen }: CardProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPressIn={onPrepare}
      onPress={onOpen}
      onLongPress={onLongPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <CardFace {...face} />
    </Pressable>
  );
}

// How a card looks, also while it is under a finger.
export function CardFace({ row, properties, names, cover }: FaceProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.border }]}>
      {cover ? <CardImage row={row} cover={cover} /> : null}
      <View style={styles.words}>
        <View style={styles.head}>
          {row.properties.icon ? <PageMark properties={row.properties} size={17} /> : null}
          <Text style={[styles.title, { color: colors.text }]}>{row.title || "Untitled"}</Text>
        </View>
        {/* A property has its own line, as on the desktop. */}
        {properties.map((property) => {
          const parts = rowValues([property], row, names);
          return parts.length > 0 ? <ValueParts key={property.id} parts={parts} wrap /> : null;
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  words: {
    minHeight: 44,
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  pressed: { opacity: 0.6 },
  head: { flexDirection: "row", gap: 6 },
  title: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: "500" },
});
