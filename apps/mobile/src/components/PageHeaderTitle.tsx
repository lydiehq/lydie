import { queries } from "@lydie/store";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, Text, useWindowDimensions } from "react-native";

import { Icon } from "@/components/Icon";
import { placesOf } from "@/core/find-pages";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

// Room for the buttons on both sides of the bar.
const BESIDE = 104;

type Props = {
  id: string;
  // The page's own, once it has scrolled under the bar; empty before.
  title: string;
};

// The bar of a page: what the page is in, then its title. Pressed, the way up and the page's actions.
export function PageHeaderTitle({ id, title }: Props) {
  const { tree, hosted } = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const place = placesOf(useLive(queries.paths([id])).data, tree).get(id)?.place;
  if (!place) return null;
  const inside = place.above.at(-1)?.title ?? place.section ?? (hosted ? "Lydie Cloud" : "Notes");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title || `In ${inside}`}
      accessibilityHint="Shows where the page is and what you can do with it"
      onPress={() => router.push({ pathname: "/page-menu", params: { page: id } })}
      style={({ pressed }) => [
        styles.title,
        { maxWidth: width - 2 * BESIDE },
        pressed && styles.dimmed,
      ]}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
        style={[
          styles.text,
          title ? [styles.own, { color: colors.text }] : { color: colors.secondary },
        ]}
      >
        {title || inside}
      </Text>
      <Icon
        name={{ ios: "chevron.down", android: "keyboard_arrow_down" }}
        size={10}
        weight="semibold"
        color={colors.secondary}
        most={1.3}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  title: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 5 },
  text: { flexShrink: 1, fontSize: 15 },
  own: { fontSize: 17, fontWeight: "600" },
  dimmed: { opacity: 0.5 },
});
