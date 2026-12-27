import type { CollectionCard as CardState, CollectionCover } from "@lydie/contract/screens";
import { memo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import type { Dispatch } from "@/components/collection/body-props";
import { CardImage } from "@/components/collection/CardImage";
import { ValueParts } from "@/components/collection/ValueParts";
import { PageMark } from "@/components/PageMark";
import { PageMenu } from "@/components/PageMenu";
import type { ExtraAction } from "@/components/PageMenu";
import type { PageKind } from "@/core/page-kind";
import { useTheme } from "@/theme";

type FaceProps = { card: CardState; cover: CollectionCover | null };

type Props = FaceProps & {
  menu: PageKind;
  // Puts the card in another column: in its menu, or where there is none, what a long hold does.
  regroup?: Omit<ExtraAction, "onPress"> & { onPress: (card: CardState) => void };
  dispatch: Dispatch;
};

export const CollectionCard = memo(function CollectionCard(props: Props) {
  const { card, cover, menu, regroup, dispatch } = props;
  const values = card.lines.flatMap((line) => line.values.map((value) => value.text));
  const label = [card.title, ...values].join(", ");
  const extra = regroup ? { ...regroup, onPress: () => regroup.onPress(card) } : undefined;
  return (
    <PageMenu page={card} kind={menu} label={label} extra={extra}>
      {(onHold) => (
        <Card
          face={{ card, cover }}
          label={label}
          onLongPress={Platform.OS === "ios" ? undefined : extra?.onPress}
          onPrepare={() => {
            onHold();
            dispatch({ type: "pressPage", page: card.id });
          }}
          onOpen={() => dispatch({ type: "openPage", page: card.id })}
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
export function CardFace({ card, cover }: FaceProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.border }]}>
      {cover ? <CardImage card={card} cover={cover} /> : null}
      <View style={styles.words}>
        <View style={styles.head}>
          {card.icon ? <PageMark properties={{ icon: card.icon }} size={17} /> : null}
          <Text style={[styles.title, { color: colors.text }]}>{card.title}</Text>
        </View>
        {/* A property has its own line, as on the desktop. */}
        {card.lines.map(({ id, values }) => (
          <ValueParts key={id} parts={values} wrap />
        ))}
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
