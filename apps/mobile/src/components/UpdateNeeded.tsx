import type { WorkspacesState } from "@lydie/contract/screens";
import { Linking, Platform } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { FormButton, Note } from "@/components/FormControls";
import { updateLink } from "@/core/update-link";

const LINK = updateLink(process.env.EXPO_PUBLIC_LYDIE_UPDATE_URL, Platform.OS);

export const openStore = () =>
  void Linking.openURL(LINK).catch(alertFailure("Could not open the store"));

type Props = { update: NonNullable<WorkspacesState["update"]>; onPress: () => void };

// Lydie Cloud refuses this version of the app as too old.
export function UpdateNeeded({ update, onPress }: Props) {
  return (
    <>
      <Note>{update.text}</Note>
      <FormButton title={update.button} primary onPress={onPress} />
    </>
  );
}
