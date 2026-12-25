import { Alert } from "react-native";

import type { CreatedRow } from "@/core/collection";

export function sayWithoutText({ withoutText }: CreatedRow) {
  if (withoutText) Alert.alert("Made from the template, without its text", "Add it on the web.");
}
