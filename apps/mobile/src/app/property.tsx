import { queries } from "@lydie/store";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";

import { PropertySheet } from "@/components/property/PropertySheet";
import { useDefinition } from "@/core/collection-hooks";
import { useLive } from "@/core/react";

// One property of a page, edited in a sheet over it.
export default function PropertyScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ page: string; property: string }>();
  const page = useLive(queries.getDoc(params.page, { includeBody: false })).data[0]?.document;
  const definition = useDefinition(page?.parentId ?? null).data[0];
  const property = definition?.properties.find((p) => p.id === params.property);
  return (
    <>
      <Stack.Screen options={{ title: property?.name ?? "" }} />
      {page && definition && property ? (
        <PropertySheet
          definition={definition}
          property={property}
          page={page}
          onDone={() => router.back()}
        />
      ) : null}
    </>
  );
}
