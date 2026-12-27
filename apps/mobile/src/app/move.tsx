import type { DatabaseDefinition, DatabaseView, GroupKey } from "@lydie/contract";
import { groupLabel, optionFor } from "@lydie/contract/collection";
import { queries } from "@lydie/store";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { ValueParts } from "@/components/collection/ValueParts";
import { PickRow } from "@/components/property/PickList";
import { listParams, moveRow } from "@/core/collection";
import { useAsking, useDefinition, useOpenView, useViewWindow } from "@/core/collection-hooks";
import { collectionProbeHooks } from "@/core/collection-probe-hooks";
import { pageRow } from "@/core/collection-row";
import { useCore, useLive } from "@/core/react";

type Params = { collection: string; view: string; row: string; from: string };

// The groups of a board, to move a page to.
export default function MoveScreen() {
  const params = useLocalSearchParams<Params>();
  const definition = useDefinition(params.collection).data[0];
  return definition ? (
    <Groups
      definition={definition}
      viewId={params.view}
      rowId={params.row}
      from={JSON.parse(params.from) as GroupKey}
    />
  ) : null;
}

type Props = {
  definition: DatabaseDefinition;
  viewId: string;
  rowId: string;
  from: GroupKey;
};

function Groups({ definition, viewId, rowId, from }: Props) {
  // As it is shown: the person may have grouped it by something else.
  const { view, edited } = useOpenView(definition, viewId);
  return view ? (
    <Choices definition={definition} view={view} edited={edited} rowId={rowId} from={from} />
  ) : null;
}

type ChoicesProps = Omit<Props, "viewId"> & { view: DatabaseView; edited: boolean };

function Choices({ definition, view, edited, rowId, from }: ChoicesProps) {
  const core = useCore();
  const router = useRouter();
  const page = useLive(queries.getDoc(rowId, { includeBody: false })).data[0]?.document;
  const { groups } = useViewWindow({
    ...listParams(definition, view, useAsking()),
    window: { offset: 0, limit: 0 },
  });
  const property = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const pick = (group: GroupKey) => {
    router.back();
    if (group === from || !page) return;
    moveRow(core, definition, { view, edited }, { row: pageRow(page, []), group, from }).catch(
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
