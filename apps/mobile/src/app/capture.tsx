import { Stack } from "expo-router";
import { Alert, ScrollView, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { WidgetTitles } from "@/components/capture/WidgetTitles";
import { FormButton, Note } from "@/components/FormControls";
import { ROW } from "@/components/RowSurface";
import { captureQueue, useCaptures } from "@/core/capture";
import { titleOf } from "@/core/capture-item";
import { hasShareSheet } from "@/core/capture-native";
import type { HeldItem } from "@/core/capture-queue";
import { useTheme } from "@/theme";

const failed = alertFailure("That did not work");

export default function CaptureScreen() {
  const { colors } = useTheme();
  const { held, busy } = useCaptures();
  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Stack.Screen options={{ title: "Sharing and widgets" }} />
      {held.map((item) => (
        <Held key={item.id} held={item} busy={busy} />
      ))}
      {held.length > 0 ? (
        <FormButton
          title="Try again"
          primary
          pending={busy}
          onPress={() => void captureQueue?.drain().catch(failed)}
        />
      ) : (
        <Note>
          Share a link, text, a photo or a file from another app and choose Lydie. It becomes a page
          the next time you open Lydie. Nothing is waiting now.
        </Note>
      )}
      {hasShareSheet ? <WidgetTitles /> : null}
    </ScrollView>
  );
}

function Held({ held, busy }: { held: HeldItem; busy: boolean }) {
  const { colors } = useTheme();
  const { id, item, reason } = held;
  const title = item ? titleOf(item) : "Shared item";
  const place = item?.destination.kind === "hosted" ? item.destination.name : null;
  const discard = () =>
    Alert.alert(`Delete “${title}”?`, "It was not saved anywhere else in Lydie.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => void captureQueue?.discard(id).catch(failed),
      },
    ]);
  return (
    <View style={[styles.held, { borderColor: colors.border }]}>
      <Text numberOfLines={2} style={[styles.title, { color: colors.text }]}>
        {title}
      </Text>
      <Note>{place ? `For ${place}. ${reason}` : reason}</Note>
      {place ? (
        <FormButton
          title="Save on this phone instead"
          disabled={busy}
          onPress={() => void captureQueue?.redirect(id, { kind: "local" }).catch(failed)}
        />
      ) : null}
      <FormButton title="Delete" disabled={busy} onPress={discard} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: ROW.inset + ROW.pad, paddingVertical: 16, gap: 16 },
  held: { gap: 8, paddingBottom: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 17, fontWeight: "600" },
});
