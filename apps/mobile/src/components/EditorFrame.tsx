import type { FindRequest } from "@lydie/plume";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useReducer, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { Animated, Linking, StyleSheet, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BlockPanel } from "@/components/editor-tools/BlockPanel";
import { EditorBar } from "@/components/editor-tools/EditorBar";
import { FIND_BAR_HEIGHT, FindBar } from "@/components/editor-tools/FindBar";
import { InsertPanel } from "@/components/editor-tools/InsertPanel";
import { UploadLine } from "@/components/editor-tools/UploadLine";
import { useAddPhotos } from "@/components/editor-tools/use-add-photos";
import { FocusText } from "@/components/focus-text";
import { useOpenPage } from "@/components/use-open-page";
import { toolsOf } from "@/core/editor-tools";
import type { FindReport } from "@/core/editor-tools";
import { FIND_CLOSED, findable, findReducer } from "@/core/page-find";
import { linkedPage } from "@/core/pages";
import { useCore } from "@/core/react";
import { EDITOR_TOOLBAR_HEIGHT, externalUrl } from "@/editor";
import type { EditorFormatState, EditorLink, EditorWebViewRef } from "@/editor";
import { probeHooks } from "@/editor/plume-probe-hooks";
import type { Typeahead } from "@/editor/typeahead";
import { TypeaheadList } from "@/editor/TypeaheadList";
import { useTheme } from "@/theme";

// The WebView's own words (editor-web's mount-editor.tsx).
export const PLACEHOLDER = "Write something, or type / for blocks";

const HEAD = "page-head";
const FOOT = "page-foot";
const BESIDE = [HEAD, FOOT];

// What an editor in the frame is given.
export type FramedEditor = {
  insets: { top: number; bottom: number; below: number };
  beside: string[];
  onState: (state: EditorFormatState) => void;
  onTypeahead: (typeahead: Typeahead | null) => void;
  onOpenLink: (link: EditorLink, from: string) => void;
  // `end`: where the text ends in what scrolls.
  onScrolled: (y: number, end?: number) => void;
  // How the find is going, each time that changes.
  onFind: (report: FindReport) => void;
  // Mod-f on a hardware keyboard.
  onFindAsked: () => void;
  // Images pasted into the text, as files. Absent where none can be added.
  onPasteImages?: (uris: string[]) => void;
};

type Props = {
  editor: RefObject<EditorWebViewRef | null>;
  // Over the top of the text and scrolled with it: the text scrolls itself and cannot be inside
  // another scroll view.
  head: ReactNode;
  // Under the text, likewise.
  foot?: ReactNode;
  onScrolled?: (offset: number) => void;
  children: (framed: FramedEditor) => ReactNode;
};

// A page around its editor: what stands above and below the text, and the toolbar over the keyboard.
export function EditorFrame({ editor, head, foot, onScrolled, children }: Props) {
  const core = useCore();
  const safe = useSafeAreaInsets();
  const { colors } = useTheme();
  const { open } = useOpenPage();
  const [format, setFormat] = useState<EditorFormatState | null>(null);
  const [typeahead, setTypeahead] = useState<Typeahead | null>(null);
  const [headHeight, setHeadHeight] = useState(0);
  const [footHeight, setFootHeight] = useState(0);
  const [offset] = useState(() => new Animated.Value(0));
  const [footAt] = useState(() => new Animated.Value(0));
  // Until the text says where it ends there is no place for what comes after it.
  const [ended, setEnded] = useState(false);
  const navigation = useNavigation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [find, dispatchFind] = useReducer(findReducer, FIND_CLOSED);
  const [hasTools, setHasTools] = useState(false);
  const [panel, setPanel] = useState<"insert" | "block" | null>(null);
  const tools = () => toolsOf(editor.current);
  const photos = useAddPhotos(id, tools);
  const finding = find.kind === "open";
  const editing = (format?.focused ?? false) && !finding;
  const bar = finding ? FIND_BAR_HEIGHT : editing ? EDITOR_TOOLBAR_HEIGHT : 0;
  useEffect(() => {
    if (format) probeHooks()?.format(format);
  }, [format]);

  const openFind = () => {
    if (!toolsOf(editor.current)) return;
    setPanel(null);
    dispatchFind({ type: "open" });
  };
  useEffect(
    () =>
      findable.add(id, {
        can: () => toolsOf(editor.current) !== null,
        open: () => dispatchFind({ type: "open" }),
      }),
    [id, editor],
  );
  const ask = (request: FindRequest) => {
    tools()
      ?.find(request)
      .catch((error: unknown) => console.error("Find", error));
  };

  const run = (command: string, args: Record<string, unknown> | null) => {
    tools()
      ?.run(command, args)
      .catch((error: unknown) => console.error("Editor command", error));
  };

  const openLink = async (link: EditorLink, from: string) => {
    const url = externalUrl(link);
    if (url) {
      await Linking.openURL(url);
      return;
    }
    const written = link.kind === "href" ? link.href : link.target;
    let id = linkedPage(await core.store.outgoingLinks(from), written);
    if (!id && core.hosted && link.kind !== "href") {
      // The server indexes a hosted page's links a while after they are written.
      const title = written.split("#")[0]!.trim().toLowerCase();
      const hits = await core.store.search(core.workspaceId, title, { limit: 10 });
      id = hits.find((hit) => hit.title.trim().toLowerCase() === title)?.id ?? null;
    }
    probeHooks()?.linked(id ? "page" : "missing");
    if (id) open(id);
    else void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  };

  return (
    <View style={styles.page}>
      {/* The text starts below the head, so its height comes first. */}
      {headHeight > 0
        ? children({
            insets: {
              top: headHeight,
              bottom: safe.bottom + bar,
              below: foot ? footHeight : 0,
            },
            beside: BESIDE,
            onState(state) {
              setFormat(state);
              setHasTools(toolsOf(editor.current) !== null);
              if (!state.focused) setPanel(null);
            },
            onTypeahead: setTypeahead,
            onOpenLink(link, from) {
              openLink(link, from).catch((error: unknown) => console.error("Link", error));
            },
            onScrolled(y, end) {
              offset.setValue(-y);
              if (end !== undefined) {
                footAt.setValue(end - y);
                if (!ended) setEnded(true);
              }
              onScrolled?.(y);
            },
            onFind: (report) => dispatchFind({ type: "told", report }),
            onFindAsked() {
              // Not from under a sheet.
              if (navigation.isFocused()) openFind();
            },
            onPasteImages: photos?.paste,
          })
        : null}
      {foot ? (
        <Animated.View
          onLayout={({ nativeEvent }) => setFootHeight(Math.ceil(nativeEvent.layout.height))}
          pointerEvents="box-none"
          testID={FOOT}
          style={[
            styles.beside,
            { opacity: ended ? 1 : 0, transform: [{ translateY: Animated.add(footAt, FOOT_GAP) }] },
          ]}
        >
          {foot}
        </Animated.View>
      ) : null}
      <Animated.View
        onLayout={({ nativeEvent }) => setHeadHeight(Math.ceil(nativeEvent.layout.height))}
        pointerEvents="box-none"
        testID={HEAD}
        style={[
          styles.beside,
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
          <EditorBar
            state={format}
            onCommand={(command) => editor.current?.command(command)}
            onInsert={hasTools ? () => setPanel("insert") : undefined}
            onBlock={hasTools ? () => setPanel("block") : undefined}
          />
        </KeyboardStickyView>
      ) : null}
      {editing && panel === "insert" ? (
        <InsertPanel
          onPhoto={
            photos
              ? (source) => {
                  setPanel(null);
                  photos.choose(source);
                }
              : undefined
          }
          onPick={({ command, args }) => {
            setPanel(null);
            run(command, args);
          }}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {editing && format && panel === "block" ? (
        <BlockPanel current={format.block} onRun={run} onClose={() => setPanel(null)} />
      ) : null}
      {find.kind === "open" ? (
        <FindBar
          state={find}
          onType={(query) => {
            dispatchFind({ type: "typed", query });
            ask({ query });
          }}
          onStep={(step) => ask({ step })}
          onDone={() => {
            dispatchFind({ type: "close" });
            ask({ close: true, select: true });
          }}
        />
      ) : null}
      {core.hosted ? <UploadLine documentId={id} bottom={safe.bottom + bar} /> : null}
    </View>
  );
}

// Within the room the text leaves below itself.
const FOOT_GAP = 24;

const styles = StyleSheet.create({
  page: { flex: 1, overflow: "hidden" },
  beside: { position: "absolute", top: 0, left: 0, right: 0 },
  toolbar: { position: "absolute", bottom: 0, left: 0, right: 0 },
});
