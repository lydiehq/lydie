import * as Haptics from "expo-haptics";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import { FlatList, Platform, StyleSheet, Text } from "react-native";

import { PageRow } from "@/components/PageRow";
import { SearchResults } from "@/components/SearchResults";
import { useOpenPage } from "@/components/use-open-page";
import { createPage } from "@/core/pages";
import { useCore, usePageTree } from "@/core/react";
import { useTheme } from "@/theme";

export default function HomeScreen() {
  const core = useCore();
  const router = useRouter();
  const { colors } = useTheme();
  const { rows, isLoading, error } = usePageTree();
  const { prepare, open } = useOpenPage();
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

  // A second tap while the first page is being made would make two.
  const creating = useRef(false);
  const newPage = () => {
    if (creating.current) return;
    creating.current = true;
    void Haptics.selectionAsync();
    const { id, created } = createPage(core);
    created
      .then(
        () => router.push({ pathname: "/d/[id]", params: { id, new: "1" } }),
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
      <Stack.Screen options={{ title: "Notes", headerLargeTitleEnabled: true }} />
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
          ListEmptyComponent={
            isLoading ? null : (
              <Text style={[styles.empty, { color: colors.secondary }]}>
                {error ? `Your pages could not be read. ${error.message}` : "No pages yet"}
              </Text>
            )
          }
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  empty: { fontSize: 15, textAlign: "center", marginTop: 48, paddingHorizontal: 20 },
});
