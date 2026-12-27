import { SymbolView } from "expo-symbols";
import { Text, View } from "react-native";

import { useTheme } from "@/theme";

type Props = { properties: Record<string, unknown>; collection?: boolean; size?: number };

// A page's icon: its emoji, else a symbol. Lydie's own drawings (`doodle:star`) are not drawn
// here yet and show as the symbol.
export function PageMark({ properties, collection = false, size = 20 }: Props) {
  const { colors } = useTheme();
  const icon = typeof properties.icon === "string" ? properties.icon.trim() : "";
  const box = size + 4;
  return (
    <View style={{ width: box, height: box, alignItems: "center", justifyContent: "center" }}>
      {icon && !icon.startsWith("doodle:") ? (
        <Text allowFontScaling={false} numberOfLines={1} style={{ fontSize: size - 2 }}>
          {icon}
        </Text>
      ) : (
        <SymbolView
          name={
            collection
              ? { ios: "square.grid.2x2", android: "grid_view" }
              : { ios: "doc.text", android: "description" }
          }
          size={size}
          tintColor={colors.secondary}
          weight="regular"
        />
      )}
    </View>
  );
}
