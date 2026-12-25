import { useFonts } from "expo-font";
import { SymbolView } from "expo-symbols";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { pageIcon } from "@/core/page-icon";
import { useTheme } from "@/theme";

// Vector artwork as a font: it takes any size and colour, and needs no drawing module.
const FONT = { "Lydie page icons": require("../../assets/page-icons.otf") as number };

// At the largest accessibility sizes the title needs the row's width more than the icon does.
const MAX_SCALE = 2;

type Props = { properties: Record<string, unknown>; collection?: boolean; size?: number };

// A page's icon, else a symbol for what the page is. It grows with the system's text size.
export function PageMark({ properties, collection = false, size = 20 }: Props) {
  const { colors, dark } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [loaded, failed] = useFonts(FONT);
  const found = pageIcon(properties, { size, dark });
  const icon = found?.kind === "drawing" && failed ? null : found;
  const side = Math.round(size * Math.min(fontScale, MAX_SCALE));
  return (
    <View style={[styles.box, { width: side + 4, height: side + 4 }]}>
      {!icon ? (
        <SymbolView
          name={
            collection
              ? { ios: "square.grid.2x2", android: "grid_view" }
              : { ios: "doc.text", android: "description" }
          }
          size={side}
          tintColor={colors.secondary}
          weight="regular"
        />
      ) : icon.kind === "text" ? (
        <Text
          allowFontScaling={false}
          numberOfLines={1}
          style={{ fontSize: side - 2, color: colors.text }}
        >
          {icon.text}
        </Text>
      ) : loaded ? (
        <Text
          accessible={false}
          allowFontScaling={false}
          style={[
            styles.drawing,
            { width: side, fontSize: side, lineHeight: side, color: icon.color },
          ]}
        >
          {icon.glyph}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: "center", justifyContent: "center" },
  drawing: { fontFamily: "Lydie page icons", includeFontPadding: false },
});
