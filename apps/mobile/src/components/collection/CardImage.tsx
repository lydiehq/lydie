import type { CollectionCard, CollectionCover } from "@lydie/contract/screens";
import { queries } from "@lydie/store";
import { useEffect, useState } from "react";
import { Image, StyleSheet, View } from "react-native";

import { firstImage } from "@/core/collection-cover";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

type Props = { card: CollectionCard; cover: CollectionCover };

// As tall without an image, or while it loads, as with it.
export function CardImage({ card, cover }: Props) {
  const { colors } = useTheme();
  const { fromText, height, whole } = cover;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ height, backgroundColor: colors.pressed }}
    >
      {fromText ? (
        <TextImage id={card.id} contain={whole} />
      ) : card.image ? (
        <Loaded key={card.image} documentId={card.id} src={card.image} contain={whole} />
      ) : null}
    </View>
  );
}

function TextImage({ id, contain }: { id: string; contain: boolean }) {
  const markdown = useLive(queries.getDoc(id)).data[0]?.body?.markdown ?? "";
  const source = firstImage(markdown);
  return source ? <Loaded key={source} documentId={id} src={source} contain={contain} /> : null;
}

type LoadedProps = { documentId: string; src: string; contain: boolean };

function Loaded({ documentId, src, contain }: LoadedProps) {
  const { images, hosted } = useCore();
  const [url, setUrl] = useState<string | null>(null);
  // A signed address ends, so one that does not load is asked for once more.
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let left = false;
    const answer = hosted
      ? hosted.resolveImage({ documentId, src, fresh })
      : images?.resolve({ documentId, src });
    answer?.then(
      (found) => {
        if (!left) setUrl(found.kind === "url" ? found.url : null);
      },
      (error: unknown) => console.warn("Card image", error),
    );
    return () => {
      left = true;
    };
  }, [images, hosted, documentId, src, fresh]);
  return url ? (
    <Image
      source={{ uri: url }}
      resizeMode={contain ? "contain" : "cover"}
      onError={() => {
        setUrl(null);
        if (hosted) setFresh(true);
      }}
      style={StyleSheet.absoluteFill}
    />
  ) : null;
}
