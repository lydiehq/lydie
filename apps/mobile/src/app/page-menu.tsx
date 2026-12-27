import { Stack, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import type { SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { FindInPageRow } from "@/components/editor-tools/FindInPageRow";
import { Icon } from "@/components/Icon";
import { markSize, PageMark } from "@/components/PageMark";
import { PickNote } from "@/components/property/PickList";
import { ROW, RowSurface } from "@/components/RowSurface";
import { useOpenPage } from "@/components/use-open-page";
import { openPageMenu, SYMBOLS, usePageMenuEffects } from "@/components/use-page-menu";
import { screensBack } from "@/core/find-pages";
import { useScreenState } from "@/core/page-hooks";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

// Over an open page, or a list that has it: the pages it is in, to go up to, and what can be done with it.
export default function PageMenuScreen() {
  const { page: id } = useLocalSearchParams<{ page: string }>();
  const core = useCore();
  const router = useRouter();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const { prepare, hrefOf } = useOpenPage();
  const [screen] = useState(() => openPageMenu(core, id, {}));
  const { phase, message, title, section, above, favorite, actions } = useScreenState(screen);
  const { dispatch } = screen;

  // Nothing is left to look at.
  const gone = phase === "gone";
  useEffect(() => {
    if (!gone) return;
    // The page's screen goes with the sheet, when it is what the sheet is over.
    const below = navigation.getState()?.routes ?? [];
    router.dismiss(screensBack(below, id) === null ? 1 : 2);
  }, [gone, router, navigation, id]);

  // A screen it opens takes the sheet's place.
  const instead = (page: string, isNew = false) => {
    prepare(page);
    router.replace(hrefOf(page, { isNew }));
  };
  usePageMenuEffects(screen, {
    open: instead,
    up(page) {
      const back = screensBack(navigation.getState()?.routes ?? [], page);
      if (back === null) instead(page);
      else router.dismiss(back);
    },
    move: (page) => router.replace({ pathname: "/move-page", params: { page } }),
    done: () => router.back(),
  });
  const placed = section !== null || above.length > 0;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}
      style={{ backgroundColor: colors.surface }}
    >
      <Stack.Screen options={{ title }} />
      {placed ? (
        <View style={styles.path}>
          {section ? (
            <Text style={[styles.section, { color: colors.secondary }]}>{section}</Text>
          ) : null}
          {above.map((crumb, depth) => (
            <RowSurface
              key={crumb.id}
              depth={depth}
              accessibilityLabel={crumb.title}
              accessibilityHint="Goes up to this page"
              onPress={() => dispatch({ type: "goUp", page: crumb.id })}
            >
              <PageMark properties={{ icon: crumb.icon }} collection={crumb.collection} />
              <Text numberOfLines={1} style={[styles.label, { color: colors.text }]}>
                {crumb.title}
              </Text>
            </RowSurface>
          ))}
        </View>
      ) : null}
      {placed ? <View style={[styles.rule, { backgroundColor: colors.border }]} /> : null}
      <FindInPageRow id={id} />
      {message ? <PickNote>{message}</PickNote> : null}
      {actions
        .filter((action) => action.id !== "open")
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
            onPress={() => dispatch({ type: "choose", action: action.id })}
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
