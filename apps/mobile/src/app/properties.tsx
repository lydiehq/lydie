import type { DatabaseDefinition, Document } from "@lydie/contract";
import { queries } from "@lydie/store";
import { useLocalSearchParams } from "expo-router";
import { ScrollView, StyleSheet, useWindowDimensions } from "react-native";

import { PropertyRow } from "@/components/property/PropertyRow";
import { useDefinition, useNames, useRow } from "@/core/collection-hooks";
import { allProperties } from "@/core/collection-row";
import { useLive } from "@/core/react";

// Every property of a page: those above its text are only the first of them.
export default function PropertiesScreen() {
  const { page: id } = useLocalSearchParams<{ page: string }>();
  const page = useLive(queries.getDoc(id, { includeBody: false })).data[0]?.document;
  const definition = useDefinition(page?.parentId ?? null).data[0];
  const access = useLive(queries.myAccess(id)).data[0]?.level;
  return page && definition ? (
    <Properties
      page={page}
      definition={definition}
      readOnly={access === "view" || access === "comment"}
    />
  ) : null;
}

type Props = { page: Document; definition: DatabaseDefinition; readOnly: boolean };

function Properties({ page, definition, readOnly }: Props) {
  const { fontScale } = useWindowDimensions();
  const names = useNames();
  const row = useRow(definition, page);
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.list}
    >
      {allProperties(definition, page).map((property) => (
        <PropertyRow
          key={property.id}
          property={property}
          row={row}
          names={names}
          readOnly={readOnly}
          height={Math.round(44 * Math.max(1, fontScale))}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
});
