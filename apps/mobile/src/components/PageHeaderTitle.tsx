import { Pressable, StyleSheet, Text, useWindowDimensions } from "react-native";

import { Icon } from "@/components/Icon";
import { useTheme } from "@/theme";

// Room for the buttons on both sides of the bar.
const BESIDE = 104;

type Props = {
  // What the page is in.
  inside: string;
  // The page's own, once it has scrolled under the bar; empty before.
  title: string;
  onPress: () => void;
};

// The bar of a page: what the page is in, then its title. Pressed, the way up and the page's actions.
export function PageHeaderTitle({ inside, title, onPress }: Props) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title || `In ${inside}`}
      accessibilityHint="Shows where the page is and what you can do with it"
      onPress={onPress}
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
