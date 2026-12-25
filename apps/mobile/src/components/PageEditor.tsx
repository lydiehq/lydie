import type { Document } from "@lydie/contract";
import { useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Alert, Platform, StyleSheet, Text } from "react-native";

import { EditorFrame, PLACEHOLDER } from "@/components/EditorFrame";
import { saveBody } from "@/core/pages";
import { useCore } from "@/core/react";
import { EditorWebView } from "@/editor";
import type { EditorWebViewRef } from "@/editor";
import { probeHooks } from "@/editor/plume-probe-hooks";
import { undrawnNode } from "@/editor/plume-session";
import { PlumeEditorView } from "@/editor/PlumeEditorView";
import { useTheme } from "@/theme";

// The native editor (iOS): with it no page opens in the WebView. One with a block it cannot draw is
// shown to read.
const PLUME = process.env.EXPO_PUBLIC_PLUME === "1" && Platform.OS === "ios";

type Props = {
  page: Document;
  markdown: string;
  // The page's title and properties.
  head: ReactNode;
  onScrolled: (offset: number) => void;
};

export function PageEditor({ page, markdown, head, onScrolled }: Props) {
  const core = useCore();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const editor = useRef<EditorWebViewRef>(null);
  // Decided once for the page: it is a parse of the whole body, too slow to repeat on every save of
  // a long page.
  const [undrawn] = useState(() => (PLUME ? undrawnNode(markdown) : null));

  // Leaving takes the editor with it. The slide starts well before the screen is removed, so what
  // was typed last is reported and saved meanwhile, without holding up the swipe back.
  useEffect(() => {
    const flush = (event: string) => {
      probeHooks()?.flushed(`${event}${editor.current ? "" : " (no editor)"}`);
      void editor.current?.flush();
    };
    const subscriptions = (["transitionStart", "beforeRemove", "blur"] as const).map((event) =>
      navigation.addListener(event as "blur", () => flush(event)),
    );
    return () => {
      for (const off of subscriptions) off();
    };
  }, [navigation]);

  const save = (text: string, _revision: number, changedId: string) => {
    saveBody(core, changedId, text).catch((error: unknown) =>
      Alert.alert("Could not save", error instanceof Error ? error.message : String(error)),
    );
  };
  const onError = (message: string) => console.error("Editor:", message);

  return (
    <EditorFrame
      editor={editor}
      onScrolled={onScrolled}
      head={
        <>
          {head}
          {undrawn ? (
            <Text style={[styles.undrawn, { color: colors.secondary }]}>
              {`This page has a block this app cannot show yet (${undrawn}), so you can only read it here.`}
            </Text>
          ) : null}
        </>
      }
    >
      {({ onScrolled: scrolled, onTypeahead, beside, insets, ...framed }) =>
        PLUME ? (
          <PlumeEditorView
            ref={editor}
            docId={page.id}
            markdown={markdown}
            insets={insets}
            beside={beside}
            editable={undrawn === null}
            resolveImage={core.images?.resolve}
            placeholder={PLACEHOLDER}
            onChange={save}
            onError={onError}
            onTypeahead={onTypeahead}
            onScrolled={scrolled}
            {...framed}
          />
        ) : (
          <EditorWebView
            ref={editor}
            docId={page.id}
            markdown={markdown}
            insets={{ top: insets.top, bottom: insets.bottom }}
            onChange={save}
            onError={onError}
            onScroll={({ nativeEvent }) => scrolled(nativeEvent.contentOffset.y)}
            {...framed}
          />
        )
      }
    </EditorFrame>
  );
}

const styles = StyleSheet.create({
  undrawn: { fontSize: 15, lineHeight: 20, paddingHorizontal: 20, paddingBottom: 12 },
});
