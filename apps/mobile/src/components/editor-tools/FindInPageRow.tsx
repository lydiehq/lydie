import { useRouter } from "expo-router";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { Icon } from "@/components/Icon";
import { markSize } from "@/components/PageMark";
import { RowSurface } from "@/components/RowSurface";
import { findable } from "@/core/page-find";
import { useTheme } from "@/theme";

// In the menu of a page that is open under it.
export function FindInPageRow({ id }: { id: string }) {
  const router = useRouter();
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  if (!findable.has(id)) return null;
  const find = () => {
    router.back();
    findable.open(id);
  };
  return (
    <RowSurface accessibilityLabel="Find in page" onPress={find}>
      <View style={[styles.icon, { width: markSize(fontScale) }]}>
        <Icon
          name={{ ios: "doc.text.magnifyingglass", android: "find_in_page" }}
          size={18}
          color={colors.text}
        />
      </View>
      <Text style={[styles.label, { color: colors.text }]}>Find in page</Text>
    </RowSurface>
  );
}

const styles = StyleSheet.create({
  icon: { alignItems: "center" },
  label: { flex: 1, fontSize: 17, paddingVertical: 10 },
});
