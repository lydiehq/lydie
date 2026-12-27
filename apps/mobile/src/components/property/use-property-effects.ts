import type { PagePropertiesEffect } from "@lydie/contract/screens";
import { useRouter } from "expo-router";
import { Linking } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { showToast, unhandled } from "@/components/effects";

// What the properties of a page ask for, over its text and in the sheet of all of them.
export function usePropertyEffects() {
  const router = useRouter();
  return (effect: PagePropertiesEffect) => {
    switch (effect.type) {
      case "editProperty": {
        const { page, property } = effect;
        router.push({ pathname: "/property", params: { page, property } });
        return;
      }
      case "openAddress":
        Linking.openURL(effect.address).catch(alertFailure(effect.failed));
        return;
      case "toast":
        showToast(effect);
        return;
      default:
        unhandled(effect);
    }
  };
}
