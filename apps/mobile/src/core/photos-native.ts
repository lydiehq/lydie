import { requireOptionalNativeModule } from "expo";
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";

import type { NewImage } from "./local-images";
import { photoName, PHOTOS_ON } from "./photos";
import type { PhotoSource, PickedPhoto } from "./photos";

type PhotosModule = {
  hasCamera: boolean;
  canScan: boolean;
  // A copy that is upright, no larger than `maxSide`, without a place or any other metadata: PNG for
  // a PNG or an image with transparency, a GIF as it is, else JPEG.
  prepare(
    uri: string,
    options: { maxSide: number; quality: number },
  ): Promise<{ uri: string; contentType: string }>;
  // The system's document scanner: one JPEG for each page, none when it was cancelled.
  scan(): Promise<string[]>;
};

const native = PHOTOS_ON ? requireOptionalNativeModule<PhotosModule>("LydiePhotos") : null;

export const canAddPhotos = native !== null;

// Longer than any iPhone's screenshot, so those keep their pixels.
const MAX_SIDE = 3000;
const QUALITY = 0.82;
const MOST_AT_ONCE = 20;

// Without the module a photo would keep its place, so there are none then.
export function photoSources(): PhotoSource[] {
  if (!native) return [];
  return [
    "library",
    ...(native.hasCamera ? (["camera"] as const) : []),
    ...(native.canScan ? (["scan"] as const) : []),
  ];
}

export const hasClipboardImage = async (): Promise<boolean> =>
  native !== null && (await Clipboard.hasImageAsync());

export class CameraRefusedError extends Error {
  override readonly name = "CameraRefusedError";
  constructor() {
    super("Lydie may not use the camera");
  }
}

// Empty when the person cancelled.
export async function pickPhotos(source: PhotoSource): Promise<PickedPhoto[]> {
  switch (source) {
    case "library":
      return assets(
        await ImagePicker.launchImageLibraryAsync({
          mediaTypes: "images",
          allowsMultipleSelection: true,
          orderedSelection: true,
          selectionLimit: MOST_AT_ONCE,
          quality: 1,
          preferredAssetRepresentationMode:
            ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
        }),
      );
    case "camera": {
      const { granted } = await ImagePicker.requestCameraPermissionsAsync();
      if (!granted) throw new CameraRefusedError();
      return assets(await ImagePicker.launchCameraAsync({ mediaTypes: "images", quality: 1 }));
    }
    case "scan":
      return (await native!.scan()).map((uri) => ({ uri }));
    case "clipboard": {
      const image = await Clipboard.getImageAsync({ format: "png" });
      if (!image) return [];
      const file = new File(Paths.cache, `pasted-${Date.now()}.png`);
      file.write(image.data.slice(image.data.indexOf(",") + 1), { encoding: "base64" });
      return [{ uri: file.uri }];
    }
  }
}

const assets = (result: ImagePicker.ImagePickerResult): PickedPhoto[] =>
  (result.assets ?? []).map(({ uri, fileName }) => ({ uri, name: fileName }));

function removeFile(uri: string) {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch (error) {
    // In the caches folder, which the system empties too.
    console.warn("A photo's copy", error);
  }
}

export async function readPhoto(
  picked: PickedPhoto,
  source: PhotoSource,
): Promise<Omit<NewImage, "documentId">> {
  if (!native) throw new Error("This version of the app cannot add photos");
  let prepared: { uri: string; contentType: string } | null = null;
  try {
    prepared = await native.prepare(picked.uri, { maxSide: MAX_SIDE, quality: QUALITY });
    return {
      name: photoName(picked, source, new Date()),
      contentType: prepared.contentType,
      data: await new File(prepared.uri).bytes(),
    };
  } finally {
    removeFile(picked.uri);
    if (prepared) removeFile(prepared.uri);
  }
}
