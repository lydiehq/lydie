import { useLocalSearchParams } from "expo-router";
import { ScrollView, StyleSheet, useWindowDimensions } from "react-native";

import { useEffects } from "@/components/effects";
import { PickNote } from "@/components/property/PickList";
import { PropertyRow } from "@/components/property/PropertyRow";
import { usePropertyEffects } from "@/components/property/use-property-effects";
import { usePageProperties } from "@/core/page-hooks";

// Every property of a page: those above its text are only the first of them.
export default function PropertiesScreen() {
  const { page } = useLocalSearchParams<{ page: string }>();
  const { fontScale } = useWindowDimensions();
  const { state, screen } = usePageProperties(page);
  useEffects(screen, usePropertyEffects());
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}
    >
      {state.message ? <PickNote>{state.message}</PickNote> : null}
      {state.properties.map((line) => (
        <PropertyRow
          key={line.id}
          pageId={page}
          line={line}
          dispatch={screen.dispatch}
          height={Math.round(44 * Math.max(1, fontScale))}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
});
