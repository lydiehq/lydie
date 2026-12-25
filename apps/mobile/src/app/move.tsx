import type { DatabaseDefinition, DatabaseView, GroupKey } from "@lydie/contract";
import { groupLabel, optionFor } from "@lydie/contract/collection";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { ValueParts } from "@/components/collection/ValueParts";
import { PickRow } from "@/components/property/PickList";
import { listParams, moveRow } from "@/core/collection";
import { useAsking, useDefinition, useViewWindow } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { useCore } from "@/core/react";

type Params = { collection: string; view: string; row: string; from: string };

// The groups of a board, to move a page to.
export default function MoveScreen() {
  const params = useLocalSearchParams<Params>();
  const definition = useDefinition(params.collection).data[0];
  const view = definition?.views.find((v) => v.id === params.view);
  return definition && view ? (
    <Groups
      definition={definition}
      view={view}
      rowId={params.row}
      from={JSON.parse(params.from) as GroupKey}
    />
  ) : null;
}

type Props = {
  definition: DatabaseDefinition;
  view: DatabaseView;
  rowId: string;
  from: GroupKey;
};

function Groups({ definition, view, rowId, from }: Props) {
  const core = useCore();
  const router = useRouter();
  const { groups } = useViewWindow({
    ...listParams(definition, view, useAsking()),
    window: { offset: 0, limit: 0 },
  });
  const property = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const pick = (group: GroupKey) => {
    router.back();
    if (group === from) return;
    moveRow(core, { rowId, viewId: view.id, group, fromGroup: from }).catch(
      alertFailure("Could not move the page"),
    );
  };
  useEffect(() => {
    collectionProbeHooks()?.moving({ groups: groups.map((group) => group.key), pick });
  });
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.list}>
      {groups.map(({ key }) => {
        const label = groupLabel(key, property);
        const color = property && key !== null ? optionFor(property, key)?.color : undefined;
        return (
          <PickRow
            key={JSON.stringify(key)}
            label={label}
            selected={key === from}
            onPress={() => pick(key)}
          >
            {color ? <ValueParts parts={[{ key: label, text: label, color }]} size={16} /> : null}
          </PickRow>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ list: { paddingTop: 12, paddingBottom: 32 } });
