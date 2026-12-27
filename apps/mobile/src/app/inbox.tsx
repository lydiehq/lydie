import type { InboxEffect } from "@lydie/contract/screens";
import * as Linking from "expo-linking";
import { Stack } from "expo-router";
import { FlatList, Platform, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { unhandled, useEffects } from "@/components/effects";
import { FormButton, Note } from "@/components/FormControls";
import { InboxRow } from "@/components/inbox/InboxRow";
import { ROW } from "@/components/RowSurface";
import { Skeleton } from "@/components/Skeleton";
import { useOpenPage } from "@/components/use-open-page";
import { push } from "@/core/inbox-push-native";
import { useInboxScreen } from "@/core/page-hooks";
import { useOpenComments } from "@/core/threads-hooks";
import { useTheme } from "@/theme";

export default function InboxScreen() {
  const { colors } = useTheme();
  const { prepare, open } = useOpenPage();
  const openComments = useOpenComments();
  const { state, screen } = useInboxScreen();
  const { dispatch } = screen;
  const { phase, message, canReadAll, offer, items } = state;

  const perform = (effect: InboxEffect) => {
    switch (effect.type) {
      case "openPage":
        open(effect.page);
        if (effect.thread !== null) openComments(effect.page, { thread: effect.thread });
        return;
      case "preparePage":
        prepare(effect.page);
        return;
      // The system asks once, so its question comes only after a press here.
      case "turnOnNotifications":
        push?.turnOn().catch(alertFailure(effect.failed));
        return;
      case "openSettings":
        Linking.openSettings().catch(alertFailure(effect.failed));
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  return (
    <>
      <Stack.Screen options={{ title: "Inbox" }} />
      {canReadAll ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon={Platform.OS === "ios" ? "checkmark" : undefined}
            accessibilityLabel="Mark all as read"
            onPress={() => dispatch({ type: "readAll" })}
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
        ListHeaderComponent={
          offer ? (
            <View style={styles.offer}>
              <Note>{offer.text}</Note>
              <FormButton title={offer.button} onPress={() => dispatch({ type: "pressOffer" })} />
            </View>
          ) : null
        }
        renderItem={({ item }) => (
          <InboxRow
            item={item}
            onPrepare={() => dispatch({ type: "pressItem", item: item.id })}
            onOpen={() => dispatch({ type: "openItem", item: item.id })}
          />
        )}
        ListEmptyComponent={
          phase === "loading" ? (
            <Skeleton />
          ) : (
            <Text style={[styles.empty, { color: colors.secondary }]}>{message}</Text>
          )
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: ROW.inset, paddingTop: 8, paddingBottom: 48 },
  offer: { gap: 12, paddingHorizontal: 12, paddingBottom: 16 },
  empty: {
    fontSize: 15,
    lineHeight: 21,
    textAlign: "center",
    marginTop: 48,
    paddingHorizontal: 32,
  },
});
