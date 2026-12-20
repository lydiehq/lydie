import { requireNativeView } from "expo";
import { useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";
import { StyleSheet } from "react-native";
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from "react-native";

import type { EditorWebViewRef } from "./EditorWebView";
import { createPlumeSession, toEditorLink, toFormatState, toPlumeCommand } from "./plume-session";
import type { PlumeDocument, PlumeState } from "./plume-session";
import type { EditorFormatState, EditorInsets, EditorLink } from "./protocol";

type NativeRef = {
  command(name: string, args: { level: number } | null): Promise<void>;
  flush(): Promise<void>;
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

  useImperativeHandle(ref, () => ({
    command(command) {
      const { name, args } = toPlumeCommand(command);
      void native.current?.command(name, args);
    },
    flush: async () => {
      await native.current?.flush();
    },
  }));

  if (!document) return null;
  return (
    <NativeView
      ref={native}
      document={document}
      insets={{ top: insets?.top ?? 0, bottom: insets?.bottom ?? 0 }}
      editable={editable}
      onDocument={({ nativeEvent }) => {
        try {
          const saved = session.changed(nativeEvent.id, nativeEvent.json);
          if (saved) onChange(saved.markdown, saved.revision, nativeEvent.id);
        } catch (error) {
          onError?.(`Could not save: ${error instanceof Error ? error.message : String(error)}`);
        }
      }}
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
