import { requireNativeView } from "expo";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";
import { AppState, StyleSheet } from "react-native";
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from "react-native";

import type { EditorWebViewRef } from "./EditorWebView";
import { probeHooks } from "./plume-probe-hooks";
import type { ProbeView } from "./plume-probe-hooks";
import { createPlumeSession, toEditorLink, toFormatState, toPlumeCommand } from "./plume-session";
import type { PlumeDocument, PlumeState } from "./plume-session";
import type { EditorFormatState, EditorInsets, EditorLink } from "./protocol";

type NativeRef = {
  command(name: string, args: { level: number } | null): Promise<void>;
  flush(): Promise<PlumeDocument | null>;
  probe: ProbeView["probe"];
};

type NativeProps = {
  ref?: Ref<NativeRef>;
  document: PlumeDocument;
  insets: { top: number; bottom: number };
  editable: boolean;
  onDocument: (event: NativeSyntheticEvent<PlumeDocument>) => void;
  onState: (event: NativeSyntheticEvent<PlumeState>) => void;
  onScrolled: (event: NativeSyntheticEvent<{ y: number }>) => void;
  onOpenLink: (
    event: NativeSyntheticEvent<{ id: string; type: string; attrs: Record<string, unknown> }>,
  ) => void;
  style?: StyleProp<ViewStyle>;
};

const NativeView = requireNativeView<NativeProps>("Plume");

type Props = {
  ref?: Ref<EditorWebViewRef>;
  docId: string;
  markdown: string;
  editable?: boolean;
  insets?: Partial<EditorInsets>;
  onChange: (markdown: string, revision: number, changedId: string) => void;
  onState?: (state: EditorFormatState) => void;
  onOpenLink?: (link: EditorLink, docId: string) => void;
  onError?: (message: string) => void;
  onScrolled?: (offset: number) => void;
  style?: StyleProp<ViewStyle>;
};

// The native editor, taking what `EditorWebView` takes: a page it can draw (`plumeDraws`) opens
// in a text view of the system's own instead of the WebView.
export function PlumeEditorView({
  ref,
  docId,
  markdown,
  editable = true,
  insets,
  onChange,
  onState,
  onOpenLink,
  onError,
  onScrolled,
  style,
}: Props) {
  const native = useRef<NativeRef>(null);
  const [session] = useState(createPlumeSession);
  const [document, setDocument] = useState<PlumeDocument | null>(null);

  // The view keeps the document it has while the body is one this session reported.
  const next = session.show(docId, markdown);
  if (next) setDocument(next);

  const received = (reported: PlumeDocument) => {
    probeHooks()?.document(reported.id, reported.json);
    try {
      const saved = session.changed(reported.id, reported.json);
      if (saved) onChange(saved.markdown, saved.revision, reported.id);
    } catch (error) {
      onError?.(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handle: EditorWebViewRef = {
    command(command) {
      const { name, args } = toPlumeCommand(command);
      void native.current?.command(name, args);
    },
    flush: async () => {
      const reported = await native.current?.flush();
      if (reported) received(reported);
    },
  };
  useImperativeHandle(ref, () => handle);
  // The newest handle, for effects that outlive a render.
  const latest = useRef(handle);
  useEffect(() => {
    latest.current = handle;
  });

  // As the WebView does: what was typed is saved when the app leaves the foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") void latest.current.flush();
    });
    return () => subscription.remove();
  }, []);

  // Dev builds' end-to-end probe; without it there are no hooks and this does nothing.
  const attached = document !== null;
  useEffect(() => {
    if (!attached) return;
    probeHooks()?.attach(docId, {
      probe: (steps) => native.current!.probe(steps),
      handle: {
        command: (command) => latest.current.command(command),
        flush: () => latest.current.flush(),
      },
    });
  }, [attached, docId]);

  if (!document) return null;
  return (
    <NativeView
      ref={native}
      document={document}
      insets={{ top: insets?.top ?? 0, bottom: insets?.bottom ?? 0 }}
      editable={editable}
      onDocument={({ nativeEvent }) => received(nativeEvent)}
      onState={({ nativeEvent }) => onState?.(toFormatState(nativeEvent))}
      onScrolled={({ nativeEvent }) => onScrolled?.(nativeEvent.y)}
      onOpenLink={({ nativeEvent }) => {
        const link = toEditorLink(nativeEvent.type, nativeEvent.attrs);
        if (link) onOpenLink?.(link, nativeEvent.id);
      }}
      style={[styles.editor, style]}
    />
  );
}

const styles = StyleSheet.create({ editor: { flex: 1 } });
