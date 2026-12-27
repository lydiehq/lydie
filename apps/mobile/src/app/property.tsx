import type { EditPropertyEffect } from "@lydie/contract/screens";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";

import { showToast, unhandled, useEffects } from "@/components/effects";
import { PickNote } from "@/components/property/PickList";
import { PropertySheet } from "@/components/property/PropertySheet";
import { useEditProperty } from "@/core/page-hooks";

// One property of a page, edited in a sheet over it.
export default function PropertyScreen() {
  const router = useRouter();
  const { page, property } = useLocalSearchParams<{ page: string; property: string }>();
  const { state, screen } = useEditProperty({ page, property });
  const perform = (effect: EditPropertyEffect) => {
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
  return (
    <>
      <Stack.Screen options={{ title: state.title }} />
      {state.editor ? (
        <PropertySheet
          open={{ page, property }}
          title={state.title}
          editor={state.editor}
          dispatch={screen.dispatch}
        />
      ) : state.message ? (
        <PickNote>{state.message}</PickNote>
      ) : null}
    </>
  );
}
