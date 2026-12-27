import { useLocalSearchParams } from "expo-router";

import { FilterSheet } from "@/components/collection/FilterSheet";

type Params = { collection: string; view: string; property?: string };

// What a view shows and in which order, for the person looking at it.
export default function CollectionFilterScreen() {
  const { collection, view, property } = useLocalSearchParams<Params>();
  return <FilterSheet open={{ collection, view, ...(property ? { property } : {}) }} />;
}
