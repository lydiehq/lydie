import { queries } from "@lydie/store";
import * as Haptics from "expo-haptics";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { Icon } from "@/components/Icon";
import { JumpBackIn } from "@/components/JumpBackIn";
import { markSize } from "@/components/PageMark";
import { PageRow } from "@/components/PageRow";
import { ROW, RowSurface } from "@/components/RowSurface";
import { SearchResults } from "@/components/SearchResults";
import { EmptySection, SectionHeader, ShowMore } from "@/components/SectionHeader";
import { closeSwipedRow } from "@/components/SwipeRow";
import { useOpenPage } from "@/components/use-open-page";
import { useSettled } from "@/components/use-settled";
import { homeNotice, newPageSpace } from "@/core/home";
import { newPageInSection } from "@/core/page-actions";
import { useCore, useLive, usePageTree, useSyncStatus } from "@/core/react";
import { cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

export default function HomeScreen() {
  const core = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { items, rows, isLoading, error } = usePageTree();
  const { prepare, open } = useOpenPage();
  const status = useSyncStatus();
  const workspace = useLive(queries.workspace(core.workspaceId)).data[0];
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const leaveSearch = () => {
    setSearch("");
    setSearching(false);
  };
  const notice = useSettled(status ? homeNotice(status) : null);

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

  // A second tap while the first page is being made would make two.
  const creating = useRef(false);
  const newPage = (teamspaceId: string | null, title?: string) => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    newPageInSection(core, teamspaceId, title)
      .then((id) => open(id, { isNew: true }), alertFailure("Could not make a page"))
      .finally(() => {
        creating.current = false;
      });
  };
  const newButton = (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? "square.and.pencil" : undefined}
      accessibilityLabel="New page"
      onPress={() => newPage(newPageSpace(items))}
    >
      {Platform.OS === "ios" ? undefined : "New"}
    </Stack.Toolbar.Button>
  );

  return (
    <>
      <Stack.Screen
        options={{
          title: core.hosted ? (workspace?.name ?? "Lydie Cloud") : "Notes",
          headerLargeTitleEnabled: true,
        }}
      />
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
      {/* Before the toolbars: the large title follows the screen's first native view. */}
      {search || searching ? (
        <SearchResults
          text={search}
          onPrepare={prepare}
          onOpen={open}
          onCreate={(title) => newPage(newPageSpace(items), title)}
        />
      ) : (
        <FlatList
          // Sections of a workspace that is still on its way would all say they are empty.
          data={rows.length === 0 && status?.awaitingFirstSync ? [] : items}
          keyExtractor={(item) => item.key}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.list}
          onScrollBeginDrag={closeSwipedRow}
          onLayout={() => {
            if (!isLoading) SplashScreen.hide();
          }}
          onContentSizeChange={() => {
            if (!isLoading) SplashScreen.hide();
          }}
          renderItem={({ item }) =>
            item.kind === "section" ? (
              <SectionHeader
                section={item.section}
                onToggle={core.tree.toggleSection}
                onAdd={newPage}
              />
            ) : item.kind === "empty" ? (
              <EmptySection />
            ) : item.kind === "more" ? (
              <ShowMore depth={item.depth} onPress={() => core.tree.showMore(item.level)} />
            ) : item.kind === "jump" ? (
              <JumpBackIn rows={item.rows} onPrepare={prepare} onOpen={open} />
            ) : (
              <PageRow
                page={item.row.page}
                depth={item.row.depth}
                collection={item.row.collection}
                expanded={item.row.expandable ? item.row.expanded : undefined}
                onToggle={core.tree.toggle}
                onPrepare={prepare}
                onOpen={open}
                menu={item.row.kind}
                swipes
              />
            )
          }
          ListHeaderComponent={
            error && items.length > 0 ? (
              <Text style={[styles.notice, styles.status, { color: colors.secondary }]}>
                Some of your pages could not be read. {error.message}
              </Text>
            ) : notice ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push("/account")}
                style={styles.notice}
              >
                <Text style={[styles.status, { color: colors.secondary }]}>{notice}</Text>
              </Pressable>
            ) : null
          }
          ListFooterComponent={
            isLoading ? null : (
              <RowSurface
                accessibilityLabel="Trash"
                onPress={() => router.push("/trash")}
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
          ListEmptyComponent={
            isLoading ? null : (
              <Text style={[styles.empty, { color: colors.secondary }]}>
                {error
                  ? `Your pages could not be read. ${error.message}`
                  : status?.awaitingFirstSync
                    ? "Getting your pages"
                    : "No pages yet. Make the first one with the button below."}
              </Text>
            )
          }
        />
      )}
      {Platform.OS === "ios" ? (
        <Stack.Toolbar placement="bottom">
          <Stack.Toolbar.SearchBarSlot />
          <Stack.Toolbar.Spacer />
          {newButton}
        </Stack.Toolbar>
      ) : (
        <Stack.Toolbar placement="right">{newButton}</Stack.Toolbar>
      )}
      {cloud ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "person.crop.circle" : undefined}
            accessibilityLabel="Workspaces"
            onPress={() => router.push("/account")}
          >
            {Platform.OS === "ios" ? undefined : "Workspaces"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: ROW.inset, paddingBottom: 24 },
  trash: { marginTop: 16 },
  trashIcon: { alignItems: "center" },
  trashText: { fontSize: 17 },
  notice: { minHeight: 44, justifyContent: "center", paddingHorizontal: ROW.pad },
  status: { fontSize: 15 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
