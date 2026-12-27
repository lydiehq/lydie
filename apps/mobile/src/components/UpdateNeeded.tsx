import { useSyncExternalStore } from "react";
import { Linking, Platform } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { FormButton, Note } from "@/components/FormControls";
import { cloud } from "@/core/session-native";
import { updateLink } from "@/core/update-link";

const LINK = updateLink(process.env.EXPO_PUBLIC_LYDIE_UPDATE_URL, Platform.OS);

const never = () => () => {};
const no = () => false;

// Whether Lydie Cloud refuses this version of the app as too old.
export function useOutdated(): boolean {
  const outdated = cloud?.session.outdated;
  return useSyncExternalStore(outdated?.subscribe ?? never, outdated?.get ?? no);
}

export function UpdateNeeded() {
  return (
    <>
      <Note>
        Update Lydie to keep syncing. This version is too old for Lydie Cloud. What you change until
        then is kept on this phone and sent after the update, and the notes on this phone work as
        before.
      </Note>
      <FormButton
        title="Update Lydie"
        primary
        onPress={() => {
          Linking.openURL(LINK).catch(alertFailure("Could not open the store"));
        }}
      />
    </>
  );
}
