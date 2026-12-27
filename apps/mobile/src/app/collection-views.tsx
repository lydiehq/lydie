import type { DatabaseDefinition } from "@lydie/contract";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { VIEW_SYMBOLS } from "@/components/collection/symbols";
import { PickRow } from "@/components/property/PickList";
import { useDefinition, useOpenView } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { viewChoices } from "@/core/collection-view";
import { useCore } from "@/core/react";

// The views of a collection, to open one.
export default function CollectionViewsScreen() {
  const { collection } = useLocalSearchParams<{ collection: string }>();
  const definition = useDefinition(collection).data[0];
  return definition ? <Views definition={definition} /> : null;
}

function Views({ definition }: { definition: DatabaseDefinition }) {
  const { store } = useCore();
  const router = useRouter();
  const { view: open } = useOpenView(definition);
  const pick = (viewId: string) => {
    viewChoices(store).choose(definition.database.id, viewId);
    router.back();
  };
  useEffect(() => {
    collectionProbeHooks()?.views({
      names: definition.views.map((view) => view.name),
      pick(name) {
        const view = definition.views.find((v) => v.name === name);
        if (view) pick(view.id);
      },
    });
  });
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.list}>
      {definition.views.map(({ id, name, type }) => (
        <PickRow
          key={id}
          label={name}
          icon={VIEW_SYMBOLS[type]}
          selected={id === open?.id}
          onPress={() => pick(id)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ list: { paddingTop: 12, paddingBottom: 32 } });
