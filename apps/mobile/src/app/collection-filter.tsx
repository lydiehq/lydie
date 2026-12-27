import type { DatabaseDefinition } from "@lydie/contract";
import { queries } from "@lydie/store";
import { useLocalSearchParams } from "expo-router";

import { FilterSheet } from "@/components/collection/FilterSheet";
import { useDefinition, useOpenView } from "@/core/collection-hooks";
import { useLive } from "@/core/react";

type Params = { collection: string; view: string; property?: string };

// What a view shows and in which order, for the person looking at it.
export default function CollectionFilterScreen() {
  const { collection, view, property } = useLocalSearchParams<Params>();
  const definition = useDefinition(collection).data[0];
  return definition ? <Filter definition={definition} viewId={view} propertyId={property} /> : null;
}

type Props = { definition: DatabaseDefinition; viewId: string; propertyId?: string };

function Filter({ definition, viewId, propertyId }: Props) {
  const { saved, view, edited } = useOpenView(definition, viewId);
  const access = useLive(queries.myAccess(definition.database.id)).data[0]?.level;
  if (!saved || !view) return null;
  return (
    <FilterSheet
      definition={definition}
      saved={saved}
      view={view}
      edited={edited}
      readOnly={access === "view" || access === "comment"}
      propertyId={propertyId}
    />
  );
}
