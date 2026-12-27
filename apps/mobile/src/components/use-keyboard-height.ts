import { useEffect, useState } from "react";
import { Dimensions, Keyboard, Platform } from "react-native";
import type { KeyboardEvent } from "react-native";

type Shown = { height: number; duration: number };

const heightOf = (screenY: number) => Math.max(0, Dimensions.get("window").height - screenY);

// How much of the window the keyboard covers, as it starts to move there.
export function useKeyboardHeight(): Shown {
  const [shown, setShown] = useState<Shown>(() => {
    const now = Keyboard.isVisible() ? Keyboard.metrics() : undefined;
    return { height: now ? heightOf(now.screenY) : 0, duration: 0 };
  });
  useEffect(() => {
    const moved = ({ endCoordinates, duration }: KeyboardEvent) =>
      setShown({ height: heightOf(endCoordinates.screenY), duration });
    const gone = ({ duration }: KeyboardEvent) => setShown({ height: 0, duration });
    const subscriptions =
      Platform.OS === "ios"
        ? [Keyboard.addListener("keyboardWillChangeFrame", moved)]
        : [
            Keyboard.addListener("keyboardDidShow", moved),
            Keyboard.addListener("keyboardDidHide", gone),
          ];
    return () => {
      for (const subscription of subscriptions) subscription.remove();
    };
  }, []);
  return shown;
}
