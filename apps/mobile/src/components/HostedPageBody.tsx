import { useNavigation } from "expo-router";
import { useEffect } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { FormButton } from "@/components/FormControls";
import { HostedEditor } from "@/components/HostedEditor";
import { bodyLine, useHostedBody } from "@/core/use-hosted-body";
import { useTheme } from "@/theme";

type Props = { documentId: string };

// The text of a hosted page. Give it the page's id as its `key`.
export function HostedPageBody({ documentId }: Props) {
  const { body, status } = useHostedBody(documentId);
  const { colors } = useTheme();
  const navigation = useNavigation();
  const line = bodyLine(status);
  const shown = status.kind === "ready" || status.kind === "read-only";

  // The slide starts before the view is removed, while it still answers.
  useEffect(() => {
    if (!body) return;
    const offs = (["transitionStart", "beforeRemove", "blur"] as const).map((event) =>
      navigation.addListener(event as "blur", () => void body.flush()),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [navigation, body]);

  return (
    <View style={styles.body}>
      {status.kind === "loading" ? <ActivityIndicator /> : null}
      {line ? <Text style={[styles.line, { color: colors.secondary }]}>{line}</Text> : null}
      {body && status.kind === "error" ? (
        <FormButton title="Try again" onPress={() => body.retry()} />
      ) : null}
      {body && shown ? (
        <HostedEditor documentId={documentId} body={body} editable={status.kind === "ready"} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingVertical: 12, gap: 12 },
  line: { fontSize: 15, lineHeight: 21, paddingHorizontal: 20 },
});
