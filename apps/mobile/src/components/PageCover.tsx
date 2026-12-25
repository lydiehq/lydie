import type { Document } from "@lydie/contract";
import { useEffect, useState } from "react";
import { Image, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { COVER_HEIGHT, pageCover, placeCover } from "@/core/page-cover";
import { useCore } from "@/core/react";
import { useTheme } from "@/theme";

type Props = { page: Pick<Document, "id" | "properties"> };

// As tall while an image loads, or cannot be found, as with it: the text below does not move.
export function PageCover({ page }: Props) {
  const { hosted } = useCore();
  const cover = pageCover(page.properties, hosted !== null);
  if (!cover) return null;
  if (cover.kind === "image")
    return (
      <CoverImage
        key={`${page.id} ${cover.src}`}
        documentId={page.id}
        src={cover.src}
        position={cover.position}
      />
    );
  return (
    <View
      pointerEvents="none"
      style={[
        styles.cover,
        { backgroundColor: cover.color, experimental_backgroundImage: cover.gradient },
      ]}
    />
  );
}

type ImageProps = { documentId: string; src: string; position: number };

function CoverImage({ documentId, src, position }: ImageProps) {
  const { images } = useCore();
  const { colors } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const [width, setWidth] = useState(windowWidth);
  // Undefined until it is known; null when there is no such image.
  const [url, setUrl] = useState<string | null>();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    let left = false;
    images?.resolve({ documentId, src }).then(
      (answer) => {
        if (!left) setUrl(answer.kind === "url" ? answer.url : null);
      },
      (error: unknown) => {
        console.warn("Cover", error);
        if (!left) setUrl(null);
      },
    );
    return () => {
      left = true;
    };
  }, [images, documentId, src]);

  return (
    <View
      pointerEvents="none"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={[styles.cover, { backgroundColor: colors.pressed }]}
    >
      {url ? (
        <Image
          source={{ uri: url }}
          accessible={false}
          onLoad={({ nativeEvent: { source } }) => {
            if (source.width > 0 && source.height > 0)
              setSize({ width: source.width, height: source.height });
          }}
          onError={() => setUrl(null)}
          style={[
            styles.image,
            // Its size is known once it loads; until then it fills the box, unseen.
            size
              ? placeCover(size, { width, height: COVER_HEIGHT }, position)
              : { width, height: COVER_HEIGHT, opacity: 0 },
          ]}
        />
      ) : url === null ? (
        <Text numberOfLines={1} style={[styles.missing, { color: colors.secondary }]}>
          Cover not found: {src}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { height: COVER_HEIGHT, overflow: "hidden", justifyContent: "center" },
  image: { position: "absolute" },
  missing: { fontSize: 13, textAlign: "center", paddingHorizontal: 20 },
});
