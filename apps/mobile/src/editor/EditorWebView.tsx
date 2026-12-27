import { Asset } from "expo-asset";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";
import { AppState, StyleSheet, useColorScheme, useWindowDimensions } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { WebView } from "react-native-webview";
import type { WebViewMessageEvent, WebViewProps } from "react-native-webview";

import type { EditorTools } from "@/core/editor-tools";

import { decodeToNative, encodeMessage } from "./protocol";
import type {
  EditorColorScheme,
  EditorCommand,
  EditorFormatState,
  EditorInsets,
  EditorLink,
  ToWebMessage,
} from "./protocol";

export type EditorWebViewRef = {
  command(command: EditorCommand): void;
  // Resolves once unsaved edits have gone through `onChange`. Await it before unmounting: what was
  // typed in the last moments is otherwise lost with the page.
  flush(): Promise<void>;
  // Replaces the `[[query` or `/query` being typed with a command's result (native editor only).
  complete?(command: string, args: Record<string, unknown> | null): Promise<boolean>;
} & Partial<EditorTools>;

type Props = {
  ref?: Ref<EditorWebViewRef>;
  // Change it to show another document: the page stays loaded.
  docId: string;
  markdown: string;
  editable?: boolean;
  colorScheme?: EditorColorScheme;
  // What native views cover of the editor, see `EditorInsets`.
  insets?: Partial<EditorInsets>;
  // Save `markdown` as the body of `changedId`, which is the previous document when its last edits
  // arrive after `docId` changed.
  onChange: (markdown: string, revision: number, changedId: string) => void;
  onState?: (state: EditorFormatState) => void;
  // A tapped link, for the app to open: `externalUrl` says whether it may go to the system.
  onOpenLink?: (link: EditorLink, docId: string) => void;
  // The document is on screen. Until then the editor is invisible, so a placeholder can stand there.
  onRendered?: (docId: string) => void;
  onError?: (message: string) => void;
  // Native scroll events, e.g. to move a header with the text.
  onScroll?: WebViewProps["onScroll"];
  style?: StyleProp<ViewStyle>;
};

// How long `flush` waits for a page that does not answer.
const FLUSH_TIMEOUT = 1000;
// How long the editor stays invisible waiting for the page to render a document.
const RENDER_TIMEOUT = 5000;

// One file, built by `bun run build:editor`.
let page: Promise<string> | undefined;
function editorPage(): Promise<string> {
  page ??= Asset.fromModule(require("../../editor-web/dist/editor.html") as number)
    .downloadAsync()
    .then(({ localUri }) => {
      if (!localUri) throw new Error("The editor's page has no local file");
      return localUri;
    })
    .catch((error: unknown) => {
      page = undefined;
      throw error;
    });
  return page;
}

const fileName = (url: string) => decodeURI(url.split(/[?#]/)[0]!.split("/").at(-1)!);

export function EditorWebView({
  ref,
  docId,
  markdown,
  editable = true,
  colorScheme,
  insets,
  onChange,
  onState,
  onOpenLink,
  onRendered,
  onError,
  onScroll,
  style,
}: Props) {
  const webView = useRef<WebView>(null);
  const [uri, setUri] = useState<string | null>(null);
  // The page answers once it has started (again, when the system had ended its process); each start
  // is a generation of its own.
  const [page, setPage] = useState<{ kind: "loading" } | { kind: "ready"; gen: number }>({
    kind: "loading",
  });
  const generations = useRef(0);
  // 0 while there is no page to talk to.
  const started = page.kind === "ready" ? page.gen : 0;
  const [restarts, setRestarts] = useState(0);
  const [renderedId, setRenderedId] = useState<string | null>(null);

  const systemScheme = useColorScheme();
  const scheme = colorScheme ?? (systemScheme === "dark" ? "dark" : "light");
  const { fontScale } = useWindowDimensions();
  const { top = 0, right = 0, bottom = 0, left = 0 } = insets ?? {};

  // The document the page has, with its newest body: the last one it reported or was given.
  const shown = useRef<{ docId: string; markdown: string; start: number } | null>(null);
  const revision = useRef(0);
  const flushes = useRef(new Map<number, () => void>());
  const lastFlush = useRef(0);

  const send = (message: ToWebMessage) => webView.current?.postMessage(encodeMessage(message));

  const flush = () => {
    if (!started) return Promise.resolve();
    const id = ++lastFlush.current;
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        flushes.current.delete(id);
        resolve();
      };
      const timer = setTimeout(done, FLUSH_TIMEOUT);
      flushes.current.set(id, done);
      send({ type: "flush", id });
    });
  };

  useImperativeHandle(ref, () => ({
    command(command) {
      // Android shows the keyboard only for a view that has the focus natively.
      if (command === "focus") webView.current?.requestFocus();
      send({ type: "command", command });
    },
    flush,
  }));

  const reportError = useRef(onError);
  useEffect(() => {
    reportError.current = onError;
  }, [onError]);

  useEffect(() => {
    let live = true;
    editorPage().then(
      (next) => live && setUri(next),
      (error: unknown) => live && reportError.current?.(String(error)),
    );
    return () => {
      live = false;
    };
  }, []);

  // Before the effect that opens documents: on a fresh page both run, and `init` has these too.
  useEffect(() => {
    if (started) send({ type: "setAppearance", colorScheme: scheme, fontScale });
  }, [started, scheme, fontScale]);
  useEffect(() => {
    if (started) send({ type: "setInsets", insets: { top, right, bottom, left } });
  }, [started, top, right, bottom, left]);
  useEffect(() => {
    if (started) send({ type: "setEditable", editable });
  }, [started, editable]);

  useEffect(() => {
    if (!started) return;
    const before = shown.current;
    if (before?.docId === docId && before.start === started) {
      if (before.markdown === markdown) return;
      shown.current = { ...before, markdown };
      send({ type: "setContent", docId, markdown });
      return;
    }
    // The page started again: it gets what it last had, which `markdown` may not have caught up to.
    const body = before?.docId === docId ? before.markdown : markdown;
    shown.current = { docId, markdown: body, start: started };
    send({
      type: "init",
      docId,
      markdown: body,
      editable,
      colorScheme: scheme,
      fontScale,
      insets: { top, right, bottom, left },
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the effects above follow the rest
  }, [started, docId, markdown]);

  // The system may end the app, or the page's process, any time after it leaves the screen.
  useEffect(() => {
    if (!started) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") send({ type: "flush", id: ++lastFlush.current });
    });
    return () => subscription.remove();
  }, [started]);

  const onMessage = (event: WebViewMessageEvent) => {
    const decoded = decodeToNative(event.nativeEvent.data);
    if (!decoded.ok) {
      onError?.(decoded.error);
      return;
    }
    const message = decoded.message;
    switch (message.type) {
      case "ready":
        revision.current = 0;
        setPage({ kind: "ready", gen: ++generations.current });
        return;
      case "rendered":
        setRenderedId(message.docId);
        onRendered?.(message.docId);
        return;
      case "change":
        if (message.revision <= revision.current) return;
        revision.current = message.revision;
        if (shown.current?.docId === message.docId) shown.current.markdown = message.markdown;
        onChange(message.markdown, message.revision, message.docId);
        return;
      case "state":
        if (message.state.docId === docId) onState?.(message.state);
        return;
      case "openLink":
        onOpenLink?.(message.link, message.docId);
        return;
      case "flushed":
        flushes.current.get(message.id)?.();
        return;
      case "error":
        onError?.(message.message);
    }
  };

  // The system ended the page's process, usually for memory. A new view (Android's is of no more
  // use), whose `ready` brings the document back.
  const restart = () => {
    setPage({ kind: "loading" });
    setRenderedId(null);
    // The dead page will not answer: what it held is gone either way.
    for (const done of [...flushes.current.values()]) done();
    setRestarts((count) => count + 1);
  };

  // A page that never says it rendered the document is shown anyway rather than kept invisible.
  const rendered = useRef(onRendered);
  useEffect(() => {
    rendered.current = onRendered;
  }, [onRendered]);
  useEffect(() => {
    if (!started || renderedId === docId) return;
    const timer = setTimeout(() => {
      setRenderedId(docId);
      rendered.current?.(docId);
    }, RENDER_TIMEOUT);
    return () => clearTimeout(timer);
  }, [started, docId, renderedId]);

  if (!uri) return null;
  return (
    <WebView
      key={restarts}
      ref={webView}
      source={{ uri }}
      style={[styles.page, style, renderedId === docId ? null : styles.hidden]}
      onMessage={onMessage}
      onScroll={onScroll}
      onContentProcessDidTerminate={restart}
      onRenderProcessGone={restart}
      onError={(event) => onError?.(event.nativeEvent.description)}
      // Only the page itself. Every address must pass the whitelist to be asked about here: one that
      // does not is handed to the system to open, whatever its scheme.
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) =>
        request.url.startsWith("file:") && fileName(request.url) === fileName(uri)
      }
      setSupportMultipleWindows={false}
      javaScriptCanOpenWindowsAutomatically={false}
      // iOS: that one file. Android needs file access to load it; the page's policy allows no
      // requests at all.
      allowingReadAccessToURL={uri}
      allowFileAccess
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      mixedContentMode="never"
      domStorageEnabled={false}
      geolocationEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      webviewDebuggingEnabled={__DEV__}
      // As a native text view: no form bar over the keyboard, `focus` opens it, taps mean what the
      // editor says, and the text is the size the page was told (`fontScale`).
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction={false}
      dataDetectorTypes="none"
      allowsLinkPreview={false}
      decelerationRate="normal"
      textZoom={100}
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      overScrollMode="never"
    />
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "transparent" },
  // Not removed: a page that is not laid out cannot be shown at once.
  hidden: { opacity: 0 },
});
