import type { CapturesAction, CapturesEffect, CapturesState } from "@lydie/contract/screens";
import { Stack } from "expo-router";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { WidgetTitles } from "@/components/capture/WidgetTitles";
import { askFirst, showToast, unhandled, useEffects } from "@/components/effects";
import { FormButton, Note } from "@/components/FormControls";
import { ROW } from "@/components/RowSurface";
import { useCapturesScreen } from "@/core/account-hooks";
import { useTheme } from "@/theme";

export default function CaptureScreen() {
  const { colors } = useTheme();
  const { state, screen } = useCapturesScreen();
  const { dispatch } = screen;
  const { message, items, retry, busy, widgets } = state;

  const perform = (effect: CapturesEffect) => {
    switch (effect.type) {
      case "confirm":
        askFirst(effect, dispatch);
        return;
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  return (
    <ScrollView
      style={{ backgroundColor: colors.surface }}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      <Stack.Screen options={{ title: "Sharing and widgets" }} />
      {items.map((item) => (
        <Held key={item.id} item={item} busy={busy} dispatch={dispatch} />
      ))}
      {retry ? (
        <FormButton
          title={retry}
          primary
          pending={busy}
          onPress={() => dispatch({ type: "retry" })}
        />
      ) : null}
      {message ? <Note>{message}</Note> : null}
      {widgets ? (
        <WidgetTitles
          widgets={widgets}
          onChange={(on) => dispatch({ type: "setWidgetTitles", on })}
        />
      ) : null}
    </ScrollView>
  );
}

type HeldProps = {
  item: CapturesState["items"][number];
  busy: boolean;
  dispatch: (action: CapturesAction) => void;
};

function Held({ item: { id, title, reason, redirect }, busy, dispatch }: HeldProps) {
  const { colors } = useTheme();
  return (
    <View style={[styles.held, { borderColor: colors.border }]}>
      <Text numberOfLines={2} style={[styles.title, { color: colors.text }]}>
        {title}
      </Text>
      <Note>{reason}</Note>
      {redirect ? (
        <FormButton
          title={redirect}
          disabled={busy}
          onPress={() => dispatch({ type: "redirectItem", item: id })}
        />
      ) : null}
      <FormButton
        title="Delete"
        disabled={busy}
        onPress={() => dispatch({ type: "deleteItem", item: id })}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: ROW.inset + ROW.pad, paddingVertical: 16, gap: 16 },
  held: { gap: 8, paddingBottom: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 17, fontWeight: "600" },
});
