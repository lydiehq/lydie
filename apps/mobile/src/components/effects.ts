// What several screens ask of the phone, done one way (`Effect`s of @lydie/contract/screens).
import type { HomeEffect, PageMenuEffect, Screen } from "@lydie/contract/screens";
import * as Haptics from "expo-haptics";
import { useEffect } from "react";
import { Alert } from "react-native";

import { toasts } from "@/core/toast";

type Of<T extends string> = Extract<HomeEffect | PageMenuEffect, { type: T }>;

export function showToast({ style, message, detail }: Of<"toast">) {
  toasts.show({ message, ...(detail === null ? {} : { detail }), kind: style });
}

export function feel({ style }: Of<"haptic">) {
  if (style === "selection") void Haptics.selectionAsync();
  else if (style === "light") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  else void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
}

export function askFirst(
  { ask, message, detail, confirm, destructive }: Of<"confirm">,
  dispatch: (answer: { type: "answer"; ask: string; yes: boolean }) => void,
) {
  const answer = (yes: boolean) => () => dispatch({ type: "answer", ask, yes });
  Alert.alert(message, detail ?? undefined, [
    { text: "Cancel", style: "cancel", onPress: answer(false) },
    {
      text: confirm,
      ...(destructive ? { style: "destructive" as const } : { isPreferred: true }),
      onPress: answer(true),
    },
  ]);
}

// The end of a switch over every Effect: a new one does not compile until it is done here, and one
// from a newer core is passed over.
export function unhandled(_: never) {}

// Does a screen's Effects while it is mounted. Afterwards only its toasts and `lasting` ones are: a write can
// outlast the sheet it was made in.
export function useEffects<Effect extends { type: string }>(
  screen: Pick<Screen<unknown, never, Effect>, "onEffect">,
  perform: (effect: Effect) => void,
  lasting: readonly Effect["type"][] = [],
) {
  useEffect(() => {
    const off = screen.onEffect(perform);
    return () => {
      off();
      screen.onEffect((effect) => {
        if (effect.type === "toast" || lasting.includes(effect.type)) perform(effect);
      });
    };
  });
}
