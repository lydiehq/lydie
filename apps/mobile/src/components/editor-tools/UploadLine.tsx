import { useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { uploadLine } from "@/core/hosted-photos";
import type { HostedPhotos, RefusedPhoto } from "@/core/hosted-photos";
import { useCore, useSyncStatus } from "@/core/react";
import { useTheme } from "@/theme";

const NONE: readonly RefusedPhoto[] = [];
const nothing = { get: () => NONE, subscribe: () => () => {} };

type Props = { documentId: string; bottom: number };

// How the files added here are getting on, over the bottom of an open page.
export function UploadLine({ documentId, bottom }: Props) {
  const { colors } = useTheme();
  const photos = useCore().hosted?.photos;
  const source = photos?.refused ?? nothing;
  const refused = useSyncExternalStore(source.subscribe, source.get).filter(
    (photo) => photo.documentId === documentId,
  );
  const sending = uploadLine(useSyncStatus());
  const line =
    refused.length === 0
      ? sending
      : refused.length === 1
        ? "A photo here was not uploaded"
        : `${refused.length} photos here were not uploaded`;
  if (!line) return null;
  return (
    <View pointerEvents="box-none" style={[styles.over, { bottom: bottom + 8 }]}>
      <Pressable
        accessibilityRole={refused.length > 0 ? "button" : "text"}
        disabled={refused.length === 0}
        hitSlop={8}
        onPress={() => photos && ask(photos, refused)}
        style={[styles.shape, { backgroundColor: colors.elevated, boxShadow: colors.floating }]}
      >
        <Text
          style={[styles.line, { color: refused.length > 0 ? colors.danger : colors.secondary }]}
        >
          {line}
        </Text>
      </Pressable>
    </View>
  );
}

function ask(photos: HostedPhotos, refused: readonly RefusedPhoto[]) {
  const reasons = refused.map(({ filename, reason }) => `${filename}: ${reason}`).join("\n");
  Alert.alert("Not uploaded", `Only this phone shows this.\n\n${reasons}`, [
    { text: "Close", style: "cancel" },
    {
      text: "Try again",
      isPreferred: true,
      onPress: () => {
        Promise.all(refused.map(({ id }) => photos.retry(id))).catch(
          alertFailure("Could not try again"),
        );
      },
    },
  ]);
}

const styles = StyleSheet.create({
  over: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  shape: { borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  line: { fontSize: 13, fontVariant: ["tabular-nums"] },
});
