import { queries } from "@lydie/store";
import * as Haptics from "expo-haptics";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import { FlatList, Platform, Pressable, StyleSheet, Text } from "react-native";

import { PageRow } from "@/components/PageRow";
import { SearchResults } from "@/components/SearchResults";
import { useOpenPage } from "@/components/use-open-page";
import { syncLine } from "@/core/hosted-workspace";
import { createPage } from "@/core/pages";
import { useCore, useLive, usePageTree, useSyncStatus } from "@/core/react";
import { cloud } from "@/core/session-native";
import { useTheme } from "@/theme";

export default function HomeScreen() {
  const core = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const { rows, isLoading, error } = usePageTree();
  const { prepare, open } = useOpenPage();
  const status = useSyncStatus();
  const workspace = useLive(queries.workspace(core.workspaceId)).data[0];
  const [search, setSearch] = useState("");

  // Dev builds' end-to-end check of the native editor; this branch is not in other bundles.
  const probed = useRef(false);
  useEffect(() => {
    const probe = process.env.EXPO_PUBLIC_PLUME_PROBE;
    if ((probe !== "1" && probe !== "long") || probed.current) return;
    probed.current = true;
    const { runProbe } = require("@/editor/plume-probe") as typeof import("@/editor/plume-probe");
    void runProbe(core, router, probe === "long" ? "speed" : "full");
  }, [core, router]);

  useEffect(() => {
    if (process.env.EXPO_PUBLIC_CLOUD_PROBE !== "1") return;
    const { runCloudProbe } = require("@/core/cloud-probe") as typeof import("@/core/cloud-probe");
    void runCloudProbe();
  }, []);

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
  const newPage = () => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    const { id, created } = createPage(core);
    created
      .then(
        () => open(id, { isNew: true }),
        (failure: unknown) => console.error("Creating a page failed", failure),
      )
      .finally(() => {
        creating.current = false;
      });
  };
  const newButton = (
    <Stack.Toolbar.Button
      icon={Platform.OS === "ios" ? "square.and.pencil" : undefined}
      accessibilityLabel="New page"
      onPress={newPage}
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
        onCancelButtonPress={() => setSearch("")}
        onClose={() => setSearch("")}
      />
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
      {search ? (
        <SearchResults text={search} onPrepare={prepare} onOpen={open} />
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.id}
          contentInsetAdjustmentBehavior="automatic"
          onLayout={() => {
            if (!isLoading) SplashScreen.hide();
          }}
          onContentSizeChange={() => {
            if (!isLoading) SplashScreen.hide();
          }}
          renderItem={({ item }) => (
            <PageRow
              page={item.page}
              depth={item.depth}
              collection={item.collection}
              expanded={item.expandable ? item.expanded : undefined}
              onToggle={core.tree.toggle}
              onPrepare={prepare}
              onOpen={open}
            />
          )}
          // Always there in a hosted workspace, so the list does not jump as the words change.
          ListHeaderComponent={
            status ? (
              <Pressable accessibilityRole="button" onPress={() => router.push("/account")}>
                <Text style={[styles.status, { color: colors.tertiary }]}>{syncLine(status)}</Text>
              </Pressable>
            ) : null
          }
          ListEmptyComponent={
            isLoading ? null : (
              <Text style={[styles.empty, { color: colors.secondary }]}>
                {error
                  ? `Your pages could not be read. ${error.message}`
                  : status?.awaitingFirstSync
                    ? "Getting your pages"
                    : "No pages yet"}
              </Text>
            )
          }
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  status: { fontSize: 13, paddingHorizontal: 20, paddingBottom: 8 },
  empty: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
