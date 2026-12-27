import type { DatabaseProperty, ViewRow } from "@lydie/contract";
import { queries } from "@lydie/store";
import { useEffect, useState } from "react";
import { Image, StyleSheet, View } from "react-native";

import { coverSource, firstImage } from "@/core/collection-cover";
import type { CardCover } from "@/core/collection-cover";
import { useCore, useLive } from "@/core/react";
import { useTheme } from "@/theme";

type Props = { row: ViewRow; cover: CardCover };

// As tall without an image, or while it loads, as with it.
export function CardImage({ row, cover }: Props) {
  const { colors } = useTheme();
  const { property, height, contain } = cover;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ height, backgroundColor: colors.pressed }}
    >
      {property ? (
        <PropertyImage property={property} row={row} contain={contain} />
      ) : (
        <TextImage row={row} contain={contain} />
      )}
    </View>
  );
}

type ImageProps = { row: ViewRow; contain: boolean };

function PropertyImage({ property, row, contain }: ImageProps & { property: DatabaseProperty }) {
  const source = coverSource(property, row);
  return source ? <Loaded key={source} documentId={row.id} src={source} contain={contain} /> : null;
}

function TextImage({ row, contain }: ImageProps) {
  const markdown = useLive(queries.getDoc(row.id)).data[0]?.body?.markdown ?? "";
  const source = firstImage(markdown);
  return source ? <Loaded key={source} documentId={row.id} src={source} contain={contain} /> : null;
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
