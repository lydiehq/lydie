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
import type { Typeahead } from "./typeahead";

type NativeRef = {
  command(name: string, args: Record<string, unknown> | null): Promise<void>;
  complete(name: string, args: Record<string, unknown> | null): Promise<boolean>;
  flush(): Promise<PlumeDocument | null>;
  probe: ProbeView["probe"];
};

type NativeProps = {
  ref?: Ref<NativeRef>;
  document: PlumeDocument;
  insets: { top: number; bottom: number };
  editable: boolean;
  placeholder?: string;
  onDocument: (event: NativeSyntheticEvent<PlumeDocument>) => void;
  onTypeahead: (
    event: NativeSyntheticEvent<{
      id: string;
      trigger: Typeahead["trigger"] | null;
      query: string;
    }>,
  ) => void;
  onError: (event: NativeSyntheticEvent<{ id: string; message: string }>) => void;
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
  // Shown on an empty page.
  placeholder?: string;
  // An unfinished `[[query` or `/query` before the caret, as the person types; null when it ends.
  onTypeahead?: (typeahead: Typeahead | null) => void;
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
  placeholder,
  onTypeahead,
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
      const started = performance.now();
      const saved = session.changed(reported.id, reported.json);
      probeHooks()?.timing("save on Hermes", performance.now() - started, reported.json.length);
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
    complete: async (command, args) => (await native.current?.complete(command, args)) ?? false,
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

  const receivedLatest = useRef(received);
  useEffect(() => {
    receivedLatest.current = received;
  });

  // Edits whose save failed last time this document was open are shown again: save them now.
  useEffect(() => {
    const kept = session.kept(docId);
    if (kept)
      latest.current.flush().then(
        () => receivedLatest.current(kept),
        () => {},
      );
  }, [docId, session]);
  // Dev builds' end-to-end probe; without it there are no hooks and this does nothing.
  const attached = document !== null;
  useEffect(() => {
    if (!attached) return;
    probeHooks()?.attach(docId, {
      probe: (steps) => native.current!.probe(steps),
      handle: {
        command: (command) => latest.current.command(command),
        flush: () => latest.current.flush(),
        complete: (command, args) => latest.current.complete!(command, args),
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
      placeholder={placeholder}
      onDocument={({ nativeEvent }) => received(nativeEvent)}
      onTypeahead={({ nativeEvent }) => {
        const state = nativeEvent.trigger
          ? { trigger: nativeEvent.trigger, query: nativeEvent.query }
          : null;
        probeHooks()?.typeahead(state);
        onTypeahead?.(state);
      }}
      onError={({ nativeEvent }) => {
        probeHooks()?.error(nativeEvent.message);
        onError?.(nativeEvent.message);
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
