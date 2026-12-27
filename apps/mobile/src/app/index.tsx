import type { HomeEffect } from "@lydie/contract/screens";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { askFirst, feel, showToast, unhandled } from "@/components/effects";
import { Icon } from "@/components/Icon";
import { markSize } from "@/components/PageMark";
import { ROW, RowSurface } from "@/components/RowSurface";
import { SearchResults } from "@/components/SearchResults";
import { TreeList } from "@/components/TreeList";
import { useOpenPage } from "@/components/use-open-page";
import { homeItems, homeTab, TABS } from "@/core/home";
import type { HomeTab } from "@/core/home";
import { useHome } from "@/core/page-hooks";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type ToolbarIcon = ComponentProps<typeof Stack.Toolbar.Button>["icon"];

export default function HomeScreen() {
  const core = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ tab?: string }>();
  const tab = homeTab(params.tab);
  const { fontScale } = useWindowDimensions();
  const { state, screen } = useHome();
  const { dispatch } = screen;
  const { prepare, open } = useOpenPage();
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const leaveSearch = () => {
    setSearch("");
    setSearching(false);
  };

  const perform = (effect: HomeEffect) => {
    switch (effect.type) {
      case "openPage":
        open(effect.page, { isNew: effect.isNew });
        return;
      case "preparePage":
        prepare(effect.page);
        return;
      case "openInbox":
        router.push("/inbox");
        return;
      case "openTrash":
        router.push("/trash");
        return;
      case "openWorkspaces":
        router.push("/account");
        return;
      case "confirm":
        askFirst(effect, dispatch);
        return;
      case "toast":
        showToast(effect);
        return;
      case "haptic":
        feel(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffect(() => screen.onEffect(perform));

  // Dev builds' end-to-end check of the native editor; this branch is not in other bundles.
  const probed = useRef(false);
  useEffect(() => {
    const probe = process.env.EXPO_PUBLIC_PLUME_PROBE;
    if ((probe !== "1" && probe !== "long") || core.hosted || probed.current) return;
    probed.current = true;
    const { runProbe } = require("@/editor/plume-probe") as typeof import("@/editor/plume-probe");
    void runProbe(core, router, probe === "long" ? "speed" : "full");
  }, [core, router]);

  useEffect(() => {
    if (process.env.EXPO_PUBLIC_CLOUD_PROBE !== "1") return;
    const { runCloudProbe } = require("@/core/cloud-probe") as typeof import("@/core/cloud-probe");
    void runCloudProbe(router);
  }, [router]);

  useEffect(() => {
    const probe = process.env.EXPO_PUBLIC_COLLECTION_PROBE;
    if ((probe !== "1" && probe !== "long") || core.hosted || probed.current) return;
    probed.current = true;
    const { runCollectionProbe } =
      require("@/core/collection-probe") as typeof import("@/core/collection-probe");
    void runCollectionProbe(core, router, probe === "long" ? "long" : "full");
  }, [core, router]);

  const showTab = (next: HomeTab) => {
    leaveSearch();
    router.setParams({ tab: next === "home" ? undefined : next });
  };
  const { phase, title, inbox, notice, message } = state;
  // Null on the notes on this phone, which nobody else is in.
  const inboxButton =
    inbox === null ? null : (
      <Stack.Toolbar.Button
        icon={Platform.OS === "ios" ? "tray" : undefined}
        accessibilityLabel={inbox.badge ? `Inbox, ${inbox.unread} unread` : "Inbox"}
        onPress={() => dispatch({ type: "openInbox" })}
      >
        {Platform.OS === "ios" ? undefined : <Stack.Toolbar.Label>Inbox</Stack.Toolbar.Label>}
        {inbox.badge ? <Stack.Toolbar.Badge>{inbox.badge}</Stack.Toolbar.Badge> : null}
      </Stack.Toolbar.Button>
    );
  const tabButton = (which: HomeTab, label: string, icon: ToolbarIcon, current: ToolbarIcon) => (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? (tab === which ? current : icon) : undefined}
      accessibilityLabel={tab === which ? `${label}, current` : label}
      onPress={() => showTab(which)}
    >
      {Platform.OS === "ios" ? undefined : label}
    </Stack.Toolbar.Button>
  );
  const newButton = (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? "square.and.pencil" : undefined}
      accessibilityLabel="New page"
      onPress={() => dispatch({ type: "newPage" })}
    >
      {Platform.OS === "ios" ? undefined : "New"}
    </Stack.Toolbar.Button>
  );

  return (
    <>
      <Stack.Screen
        options={{
          title: tab === "search" ? "Search" : title,
          headerLargeTitleEnabled: true,
        }}
      />
      {TABS && tab !== "search" ? null : (
        <Stack.SearchBar
          placeholder="Search"
          hideWhenScrolling={false}
          obscureBackground={false}
          onChangeText={(event) => setSearch(event.nativeEvent.text.trim())}
          onFocus={() => setSearching(true)}
          // Whichever way the field is left. What was typed keeps its results.
          onBlur={() => setSearching(false)}
          onCancelButtonPress={leaveSearch}
          onClose={leaveSearch}
        />
      )}
      {/* Before the toolbars: the large title follows the screen's first native view. */}
      {search || searching || tab === "search" ? (
        <SearchResults text={search} />
      ) : (
        <TreeList
          items={homeItems(state.sections)}
          dispatch={dispatch}
          onDrawn={() => {
            if (phase !== "loading") SplashScreen.hide();
          }}
          header={
            notice ? (
              <Pressable
                accessibilityRole={notice.pressable ? "button" : "text"}
                disabled={!notice.pressable}
                onPress={() => dispatch({ type: "openNotice" })}
                style={styles.notice}
              >
                <Text style={[styles.status, { color: colors.secondary }]}>{notice.text}</Text>
              </Pressable>
            ) : null
          }
          footer={
            phase === "loading" ? null : (
              <RowSurface
                accessibilityLabel="Trash"
                onPress={() => dispatch({ type: "openTrash" })}
                style={styles.trash}
              >
                <View style={[styles.trashIcon, { width: markSize(fontScale) }]}>
                  <Icon
                    name={{ ios: "trash", android: "delete" }}
                    size={18}
                    color={colors.secondary}
                  />
                </View>
                <Text style={[styles.trashText, { color: colors.secondary }]}>Trash</Text>
              </RowSurface>
            )
          }
          empty={
            message ? (
              <Text style={[styles.empty, { color: colors.secondary }]}>{message}</Text>
            ) : null
          }
        />
      )}
      {Platform.OS === "ios" ? (
        <Stack.Toolbar placement="bottom">
          {TABS ? (
            <>
              {tabButton("home", "Home", "house", "house.fill")}
              {tabButton("search", "Search", "magnifyingglass", "text.magnifyingglass")}
              {inboxButton}
            </>
          ) : (
            <Stack.Toolbar.SearchBarSlot />
          )}
          <Stack.Toolbar.Spacer />
          {newButton}
        </Stack.Toolbar>
      ) : (
        <Stack.Toolbar placement="right">
          {TABS
            ? tab === "search"
              ? tabButton("home", "Home", undefined, undefined)
              : tabButton("search", "Search", undefined, undefined)
            : null}
          {inboxButton}
          {newButton}
        </Stack.Toolbar>
      )}
      {Platform.OS === "ios" && !TABS && inboxButton ? (
        <Stack.Toolbar placement="right">{inboxButton}</Stack.Toolbar>
      ) : null}
      {state.canSwitch ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "person.crop.circle" : undefined}
            accessibilityLabel="Workspaces"
            onPress={() => dispatch({ type: "openWorkspaces" })}
          >
            {Platform.OS === "ios" ? undefined : "Workspaces"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  trash: { marginTop: 16 },
  trashIcon: { alignItems: "center" },
  trashText: { fontSize: 17 },
  notice: { minHeight: 44, justifyContent: "center", paddingHorizontal: ROW.pad },
  status: { fontSize: 15 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
