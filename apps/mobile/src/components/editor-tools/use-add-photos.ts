import { useEffect, useRef } from "react";
import { Alert, Linking } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import type { EditorTools } from "@/core/editor-tools";
import { addPhotos, photosOf } from "@/core/photos";
import type { PhotoSource, PickedPhoto } from "@/core/photos";
import { CameraRefusedError, pickPhotos, readPhoto } from "@/core/photos-native";
import { useCore } from "@/core/react";
import { toasts } from "@/core/toast";

type AddPhotos = {
  choose: (source: PhotoSource) => void;
};

// Null where the workspace takes no photos. `tools` is asked again once the photos are ready: the
// page may be gone by then.
export function useAddPhotos(
  documentId: string,
  tools: () => EditorTools | null,
): AddPhotos | null {
  const store = photosOf(useCore());
  const busy = useRef(false);

  useEffect(
    () =>
      store?.onRefused?.((filename) =>
        toasts.show({
          message: "A photo could not be uploaded",
          detail: `${filename} is only on this phone.`,
          kind: "error",
        }),
      ),
    [store],
  );

  if (!store) return null;

  const add = async (picked: readonly PickedPhoto[], source: PhotoSource) => {
    if (picked.length === 0) return;
    const result = await addPhotos({
      picked,
      documentId,
      store,
      read: (photo) => readPhoto(photo, source),
      insert: async (targets) => (await tools()?.run("insertEmbeds", { targets })) ?? false,
    });
    if (result.lost) {
      toasts.show({
        message: "The photo was not added",
        detail: "The page was closed first.",
        kind: "error",
      });
    } else if (result.failed > 0) {
      const which =
        picked.length === 1 ? "the photo" : `${result.failed} of ${picked.length} photos`;
      alertFailure(`Could not add ${which}`)(result.error);
    }
  };

  // One at a time: two pickers cannot be open, and photos go in in the order they were chosen.
  const once = (run: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    run()
      .catch((error: unknown) => {
        if (error instanceof CameraRefusedError) askForCamera();
        else alertFailure("Could not add the photo")(error);
      })
      .finally(() => {
        busy.current = false;
      });
  };

  return {
    choose: (source) => once(async () => add(await pickPhotos(source), source)),
  };
}

function askForCamera() {
  Alert.alert("Lydie may not use the camera", "You can allow it in Settings.", [
    { text: "Not now", style: "cancel" },
    { text: "Open Settings", isPreferred: true, onPress: () => void Linking.openSettings() },
  ]);
}
