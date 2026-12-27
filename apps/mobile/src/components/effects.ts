// What several screens ask of the phone, done one way (`Effect`s of @lydie/contract/screens).
import type { HomeEffect, PageMenuEffect } from "@lydie/contract/screens";
import * as Haptics from "expo-haptics";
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
