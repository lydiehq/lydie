import type { Document } from "@lydie/contract";
import * as Haptics from "expo-haptics";
import { useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Alert, Animated, Linking, Platform, StyleSheet, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FocusText } from "@/components/focus-text";
import { useOpenPage } from "@/components/use-open-page";
import { linkedPage, saveBody } from "@/core/pages";
import { useCore } from "@/core/react";
import { EDITOR_TOOLBAR_HEIGHT, EditorToolbar, EditorWebView, externalUrl } from "@/editor";
import type { EditorFormatState, EditorLink, EditorWebViewRef } from "@/editor";
import { probeHooks } from "@/editor/plume-probe-hooks";
import { plumeDraws } from "@/editor/plume-session";
import { PlumeEditorView } from "@/editor/PlumeEditorView";
import type { Typeahead } from "@/editor/typeahead";
import { TypeaheadList } from "@/editor/TypeaheadList";
import { useTheme } from "@/theme";

// The native editor (experiment, iOS): pages it can draw open in it, the rest in the WebView.
const PLUME = process.env.EXPO_PUBLIC_PLUME === "1" && Platform.OS === "ios";
// The WebView's own words (editor-web's mount-editor.tsx).
const PLACEHOLDER = "Write something, or type / for blocks";

type Props = {
  page: Document;
  markdown: string;
  // The page's title, over the top of the text and scrolled with it: the page in the WebView
  // scrolls itself and cannot be inside another scroll view.
  head: ReactNode;
  onScrolled: (offset: number) => void;
};

export function PageEditor({ page, markdown, head, onScrolled }: Props) {
  const core = useCore();
  const navigation = useNavigation();
  const safe = useSafeAreaInsets();
  const { colors } = useTheme();
  const { open } = useOpenPage();
  const editor = useRef<EditorWebViewRef>(null);
  const [format, setFormat] = useState<EditorFormatState | null>(null);
  const [headHeight, setHeadHeight] = useState(0);
  const [typeahead, setTypeahead] = useState<Typeahead | null>(null);
  // Decided once for the page: whether it draws is a parse of the whole body, too slow to repeat
  // on every save of a long page.
  const [native] = useState(() => PLUME && plumeDraws(markdown));
  const [offset] = useState(() => new Animated.Value(0));
  const editing = format?.focused ?? false;
  useEffect(() => {
    if (format) probeHooks()?.format(format);
  }, [format]);

  // Leaving takes the WebView with it. The slide starts well before the screen is removed, so what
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

  const openLink = async (link: EditorLink, from: string) => {
    const url = externalUrl(link);
    if (url) {
      await Linking.openURL(url);
      return;
    }
    const written = link.kind === "href" ? link.href : link.target;
    const id = linkedPage(await core.store.outgoingLinks(from), written);
    probeHooks()?.linked(id ? "page" : "missing");
    if (id) open(id);
    else void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  };

  return (
    <View style={styles.page}>
      {/* The text starts below the title, so its height comes first. */}
      {headHeight > 0 && native ? (
        <PlumeEditorView
          ref={editor}
          docId={page.id}
          markdown={markdown}
          insets={{
            top: headHeight,
            bottom: safe.bottom + (editing ? EDITOR_TOOLBAR_HEIGHT : 0),
          }}
          onChange={save}
          onState={setFormat}
          onOpenLink={(link, from) => {
            openLink(link, from).catch((error: unknown) => console.error("Link", error));
          }}
          onError={(message) => console.error("Editor:", message)}
          placeholder={PLACEHOLDER}
          onTypeahead={setTypeahead}
          onScrolled={(y) => {
            offset.setValue(-y);
            onScrolled(y);
          }}
        />
      ) : headHeight > 0 ? (
        <EditorWebView
          ref={editor}
          docId={page.id}
          markdown={markdown}
          insets={{
            top: headHeight,
            bottom: safe.bottom + (editing ? EDITOR_TOOLBAR_HEIGHT : 0),
          }}
          onChange={save}
          onState={setFormat}
          onOpenLink={(link, from) => {
            openLink(link, from).catch((error: unknown) => console.error("Link", error));
          }}
          onError={(message) => console.error("Editor:", message)}
          onScroll={({ nativeEvent }) => {
            offset.setValue(-nativeEvent.contentOffset.y);
            onScrolled(nativeEvent.contentOffset.y);
          }}
        />
      ) : null}
      <Animated.View
        onLayout={({ nativeEvent }) => setHeadHeight(Math.ceil(nativeEvent.layout.height))}
        pointerEvents="box-none"
        style={[
          styles.head,
          { backgroundColor: colors.surface, transform: [{ translateY: offset }] },
        ]}
      >
        <FocusText value={() => editor.current?.command("focus")}>{head}</FocusText>
      </Animated.View>
      {editing && format ? (
        <KeyboardStickyView style={styles.toolbar}>
          {typeahead ? (
            <TypeaheadList
              typeahead={typeahead}
              onPick={(command, args) => void editor.current?.complete?.(command, args)}
            />
          ) : null}
          <EditorToolbar state={format} onCommand={(command) => editor.current?.command(command)} />
        </KeyboardStickyView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, overflow: "hidden" },
  head: { position: "absolute", top: 0, left: 0, right: 0 },
  toolbar: { position: "absolute", bottom: 0, left: 0, right: 0 },
});
