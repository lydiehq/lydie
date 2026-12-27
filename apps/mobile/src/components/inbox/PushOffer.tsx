import * as Linking from "expo-linking";
import { useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { FormButton, Note } from "@/components/FormControls";
import { push } from "@/core/inbox-push-native";

// In the inbox, where it is clear what they would be about. The system asks once, so its question comes
// only after a press here.
export function PushOffer() {
  const state = useSyncExternalStore(push?.state.subscribe ?? never, () => push?.state.get());
  useEffect(() => {
    push?.check().catch((error: unknown) => console.warn("Notifications", error));
  }, []);
  if (!push || (state !== "off" && state !== "denied")) return null;
  const { turnOn } = push;
  return (
    <View style={styles.offer}>
      <Note>
        {state === "off"
          ? "Get a notification when someone replies to you or comments on your pages."
          : "Notifications are turned off for Lydie in Settings."}
      </Note>
      <FormButton
        title={state === "off" ? "Turn on notifications" : "Open Settings"}
        onPress={() =>
          void (state === "off" ? turnOn() : Linking.openSettings()).catch(
            alertFailure("Notifications could not be turned on"),
          )
        }
      />
    </View>
  );
}

const never = () => () => {};

const styles = StyleSheet.create({ offer: { gap: 12, paddingHorizontal: 12, paddingBottom: 16 } });
