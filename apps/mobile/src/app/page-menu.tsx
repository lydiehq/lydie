import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import type { ComponentProps } from "react";
import { useEffect } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { PageMark } from "@/components/PageMark";
import { useOpenPage } from "@/components/use-open-page";
import { SYMBOLS, usePageMenu } from "@/components/use-page-menu";
import { placesOf, screensBack } from "@/core/find-pages";
import type { Crumb } from "@/core/find-pages";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

const INDENT = 16;
const DEEPEST = 6;

// Over an open page: the pages it is in, to go up to, and what can be done with it.
export default function PageMenuScreen() {
  const { page: id } = useLocalSearchParams<{ page: string }>();
  const { tree } = useCore();
  const router = useRouter();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const { prepare, hrefOf } = useOpenPage();
  const found = placesOf(useLive(queries.paths([id])).data, tree).get(id);
  const title = found?.page.title ?? "";
  const { actions, favorite, choose } = usePageMenu({ id, title }, undefined, true, {
    fromSheet: true,
  });

  // Nothing is left to look at: the page's screen goes with the sheet.
  const gone = Boolean(found?.page.deletedAt);
  useEffect(() => {
    if (gone) router.dismiss(2);
  }, [gone, router]);

  const goTo = (crumb: Crumb) => {
    const back = screensBack(navigation.getState()?.routes ?? [], crumb.id);
    if (back !== null) {
      router.dismiss(back);
      return;
    }
    prepare(crumb.id);
    router.replace(hrefOf(crumb.id));
  };

  const place = found?.place;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      style={{ backgroundColor: colors.surface }}
    >
      <Stack.Screen options={{ title }} />
      {place && (place.section || place.above.length > 0) ? (
        <View style={[styles.path, { borderBottomColor: colors.border }]}>
          {place.section ? (
            <Text style={[styles.section, { color: colors.secondary }]}>{place.section}</Text>
          ) : null}
          {place.above.map((crumb, depth) => (
            <Pressable
              key={crumb.id}
              accessibilityRole="button"
              accessibilityLabel={crumb.title}
              accessibilityHint="Goes up to this page"
              onPress={() => goTo(crumb)}
              style={({ pressed }) => [
                styles.row,
                { paddingLeft: 20 + Math.min(depth, DEEPEST) * INDENT },
                pressed && { backgroundColor: colors.pressed },
              ]}
            >
              <PageMark properties={crumb.properties} collection={crumb.collection} />
              <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
                {crumb.title}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {actions
        ?.filter((action) => action.id !== "open")
        .map((action) => (
          <ActionRow
            key={action.id}
            title={action.title}
            icon={
              action.id === "favorite" && favorite
                ? { ios: "star.slash", android: "star" }
                : SYMBOLS[action.id]
            }
            color={action.id === "trash" ? colors.danger : colors.text}
            onPress={() => choose(action.id)}
          />
        ))}
    </ScrollView>
  );
}

type ActionProps = {
  title: string;
  icon: ComponentProps<typeof SymbolView>["name"];
  color: string;
  onPress: () => void;
};

function ActionRow({ title, icon, color, onPress }: ActionProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        styles.action,
        pressed && { backgroundColor: colors.pressed },
      ]}
    >
      <View style={styles.icon}>
        <SymbolView name={icon} size={18} tintColor={color} />
      </View>
      <Text style={[styles.label, { color }]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingBottom: 32 },
  path: { paddingBottom: 8, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  section: { fontSize: 14, fontWeight: "600", paddingHorizontal: 20, paddingVertical: 8 },
  row: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingRight: 20 },
  action: { paddingLeft: 20 },
  icon: { width: 24, alignItems: "center" },
  label: { flex: 1, fontSize: 17, paddingVertical: 10 },
});
