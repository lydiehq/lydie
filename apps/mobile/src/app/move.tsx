import type { GroupKey } from "@lydie/contract";
import type { MoveCardEffect } from "@lydie/contract/screens";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { ValueParts } from "@/components/collection/ValueParts";
import { showToast, unhandled, useEffects } from "@/components/effects";
import { PickNote, PickRow } from "@/components/property/PickList";
import { useMoveCard } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";

type Params = { collection: string; view: string; row: string; from: string };

// The groups of a board, to move a page to.
export default function MoveScreen() {
  const { collection, view, row, from } = useLocalSearchParams<Params>();
  const router = useRouter();
  const { state, screen } = useMoveCard({ collection, view, card: row, from });
  const { groups, message } = state;

  const perform = (effect: MoveCardEffect) => {
    switch (effect.type) {
      case "close":
        router.back();
        return;
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
  useEffects(screen, perform);

  const pick = (group: string) => screen.dispatch({ type: "pickGroup", group });
  useEffect(() => {
    if (groups.length > 0)
      collectionProbeHooks()?.moving({
        groups: groups.map(({ id }) => JSON.parse(id) as GroupKey),
        pick: (group) => pick(JSON.stringify(group)),
      });
  });
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.list}>
      {message ? <PickNote>{message}</PickNote> : null}
      {groups.map(({ id, label, color, selected }) => (
        <PickRow key={id} label={label} selected={selected} onPress={() => pick(id)}>
          {color ? <ValueParts parts={[{ key: id, text: label, color }]} size={16} /> : null}
        </PickRow>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ list: { paddingTop: 12, paddingBottom: 32 } });
