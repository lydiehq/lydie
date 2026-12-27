import type { CollectionViewsEffect } from "@lydie/contract/screens";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { VIEW_SYMBOLS } from "@/components/collection/symbols";
import { unhandled, useEffects } from "@/components/effects";
import { PickNote, PickRow } from "@/components/property/PickList";
import { useCollectionViews } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";

// The views of a collection, to open one.
export default function CollectionViewsScreen() {
  const { collection } = useLocalSearchParams<{ collection: string }>();
  const router = useRouter();
  const { state, screen } = useCollectionViews(collection);
  const { views, message } = state;

  const perform = (effect: CollectionViewsEffect) => {
    switch (effect.type) {
      case "close":
        router.back();
        return;
      default:
        unhandled(effect.type);
    }
  };
  useEffects(screen, perform);

  const pick = (view: string) => screen.dispatch({ type: "pickView", view });
  useEffect(() => {
    if (views.length > 0)
      collectionProbeHooks()?.views({
        names: views.map((view) => view.name),
        pick(name) {
          const view = views.find((v) => v.name === name);
          if (view) pick(view.id);
        },
      });
  });
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.list}>
      {message ? <PickNote>{message}</PickNote> : null}
      {views.map(({ id, name, type, selected }) => (
        <PickRow
          key={id}
          label={name}
          icon={VIEW_SYMBOLS[type]}
          selected={selected}
          onPress={() => pick(id)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ list: { paddingTop: 12, paddingBottom: 32 } });
