import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import type { SymbolViewProps } from "expo-symbols";
import { useEffect } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { FindInPageRow } from "@/components/editor-tools/FindInPageRow";
import { Icon } from "@/components/Icon";
import { markSize, PageMark } from "@/components/PageMark";
import { ROW, RowSurface } from "@/components/RowSurface";
import { useOpenPage } from "@/components/use-open-page";
import { SYMBOLS, usePageMenu } from "@/components/use-page-menu";
import { placesOf, screensBack } from "@/core/find-pages";
import type { Crumb } from "@/core/find-pages";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

// Over an open page, or a list that has it: the pages it is in, to go up to, and what can be done with it.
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

  // Nothing is left to look at.
  const gone = Boolean(found?.page.deletedAt);
  useEffect(() => {
    if (!gone) return;
    // The page's screen goes with the sheet, when it is what the sheet is over.
    const below = navigation.getState()?.routes ?? [];
    router.dismiss(screensBack(below, id) === null ? 1 : 2);
  }, [gone, router, navigation, id]);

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
        <View style={styles.path}>
          {place.section ? (
            <Text style={[styles.section, { color: colors.secondary }]}>{place.section}</Text>
          ) : null}
          {place.above.map((crumb, depth) => (
            <RowSurface
              key={crumb.id}
              depth={depth}
              accessibilityLabel={crumb.title}
              accessibilityHint="Goes up to this page"
              onPress={() => goTo(crumb)}
            >
              <PageMark properties={crumb.properties} collection={crumb.collection} />
              <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
                {crumb.title}
              </Text>
            </RowSurface>
          ))}
        </View>
      ) : null}
      {place && (place.section || place.above.length > 0) ? (
        <View style={[styles.rule, { backgroundColor: colors.border }]} />
      ) : null}
      <FindInPageRow id={id} />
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
  icon: SymbolViewProps["name"];
  color: string;
  onPress: () => void;
};

function ActionRow({ title, icon, color, onPress }: ActionProps) {
  const { fontScale } = useWindowDimensions();
  return (
    <RowSurface accessibilityLabel={title} onPress={onPress}>
      <View style={[styles.icon, { width: markSize(fontScale) }]}>
        <Icon name={icon} size={18} color={color} />
      </View>
      <Text style={[styles.label, { color }]}>{title}</Text>
    </RowSurface>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingBottom: 32, paddingHorizontal: ROW.inset },
  path: { paddingBottom: 8 },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: ROW.pad, marginBottom: 8 },
  section: { fontSize: 14, fontWeight: "600", paddingHorizontal: ROW.pad, paddingVertical: 8 },
  icon: { alignItems: "center" },
  label: { flex: 1, fontSize: 17, paddingVertical: 10 },
});
