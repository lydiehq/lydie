import { Stack } from "expo-router";
import { FlatList, Platform, StyleSheet, Text } from "react-native";

import { InboxRow } from "@/components/inbox/InboxRow";
import { PushOffer } from "@/components/inbox/PushOffer";
import { ROW } from "@/components/RowSurface";
import { Skeleton } from "@/components/Skeleton";
import { useOpenPage } from "@/components/use-open-page";
import { useNames } from "@/core/collection-hooks";
import type { InboxItem } from "@/core/inbox";
import { useInbox } from "@/core/inbox-hooks";
import { useCore } from "@/core/react";
import { useMe, useOpenComments } from "@/core/threads-hooks";
import { useTheme } from "@/theme";

export default function InboxScreen() {
  const { hosted } = useCore();
  const { items, unread, isLoading } = useInbox();
  const names = useNames();
  const me = useMe();
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const openComments = useOpenComments();

  const show = (item: InboxItem) => {
    hosted?.inbox.markRead(item.id);
    open(item.documentId);
    if (item.kind !== "assigned") openComments(item.documentId, { thread: item.threadId });
  };

  return (
    <>
      <Stack.Screen options={{ title: "Inbox" }} />
      {unread > 0 ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "checkmark" : undefined}
            accessibilityLabel="Mark all as read"
            onPress={() => hosted?.inbox.markAllRead()}
          >
            {Platform.OS === "ios" ? undefined : "Read all"}
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <FlatList
        data={items}
        keyExtractor={(item) => item.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.list}
        style={{ backgroundColor: colors.surface }}
        ListHeaderComponent={hosted ? PushOffer : null}
        renderItem={({ item }) => (
          <InboxRow
            item={item}
            names={names}
            me={me}
            onPrepare={() => prepare(item.documentId)}
            onOpen={() => show(item)}
          />
        )}
        ListEmptyComponent={
          isLoading ? (
            <Skeleton />
          ) : (
            <Text style={[styles.empty, { color: colors.secondary }]}>
              {hosted
                ? "Replies to you, comments on your pages and what you are assigned to show here."
                : "The notes on this phone have no comments."}
            </Text>
          )
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: ROW.inset, paddingTop: 8, paddingBottom: 48 },
  empty: {
    fontSize: 15,
    lineHeight: 21,
    textAlign: "center",
    marginTop: 48,
    paddingHorizontal: 32,
  },
});
