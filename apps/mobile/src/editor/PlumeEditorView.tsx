import { requireNativeView } from "expo";
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";
import { AppState, StyleSheet } from "react-native";
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from "react-native";

import type { EditorWebViewRef } from "./EditorWebView";
import { probeHooks } from "./plume-probe-hooks";
import type { ProbeView } from "./plume-probe-hooks";
import {
  createPlumeSession,
  saveDocument,
  saveReported,
  toEditorLink,
  toFormatState,
  toPlumeCommand,
} from "./plume-session";
import type { PlumeChanges, PlumeDocument, PlumeState, Saved } from "./plume-session";
import type { EditorFormatState, EditorInsets, EditorLink } from "./protocol";
import type { Typeahead } from "./typeahead";

type NativeRef = {
  command(name: string, args: Record<string, unknown> | null): Promise<void>;
  complete(name: string, args: Record<string, unknown> | null): Promise<boolean>;
  flush(): Promise<PlumeChanges | null>;
  document(): Promise<PlumeDocument | null>;
  probe: ProbeView["probe"];
};

type NativeProps = {
  ref?: Ref<NativeRef>;
  document: PlumeDocument;
  insets: { top: number; bottom: number };
  editable: boolean;
  placeholder?: string;
  onDocument: (event: NativeSyntheticEvent<PlumeChanges>) => void;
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
  // What the view shows: the document, the body it was made from, and the last body given. A
  // new body replaces the document unless the session reported it (a save coming back).
  const [shown, setShown] = useState<{
    docId: string;
    markdown: string;
    source: string;
    document: PlumeDocument;
  } | null>(null);
  if (shown?.docId !== docId || shown.markdown !== markdown) {
    if (shown?.docId === docId && session.isShown(docId, markdown))
      setShown({ ...shown, markdown });
    else
      setShown({
        docId,
        markdown,
        source: markdown,
        document: session.documentFor(docId, markdown),
      });
  }
  const document = shown?.document ?? null;
  const opened = shown && { docId: shown.docId, source: shown.source };
  useEffect(() => {
    if (opened) session.opened(opened.docId, opened.source);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once per document given to the view
  }, [document]);

  const saved = (docId: string, result: { saved: Saved } | { error: string }) => {
    if ("error" in result) onError?.(result.error);
    else if (result.saved) onChange(result.saved.markdown, result.saved.revision, docId);
  };

  // What the view reports changed, saved; the whole document only when the changes do not fit.
  const received = (reported: PlumeChanges): Promise<void> => {
    probeHooks()?.document(reported.id, reported.changes);
    const started = performance.now();
    return saveReported(
      session,
      reported,
      async () => (await native.current?.document()) ?? null,
    ).then((result) => {
      probeHooks()?.timing(
        "whole" in result && result.whole
          ? "save on Hermes (whole document)"
          : "save on Hermes (changes)",
        performance.now() - started,
        reported.changes.length,
      );
      saved(reported.id, result);
    });
  };

  const handle: EditorWebViewRef = {
    command(command) {
      const { name, args } = toPlumeCommand(command);
      void native.current?.command(name, args);
    },
    complete: async (command, args) => (await native.current?.complete(command, args)) ?? false,
    flush: async () => {
      const reported = await native.current?.flush();
      if (reported) await received(reported);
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

  const savedLatest = useRef(saved);
  useEffect(() => {
    savedLatest.current = saved;
  });

  // Edits whose save failed last time this document was open are shown again: save them now. The
  // engine was opened with them, so they are its baseline as well as this session's.
  useEffect(() => {
    const kept = session.kept(docId);
    if (kept) savedLatest.current(docId, saveDocument(session, kept));
  }, [docId, session]);

  // Dev builds' end-to-end probe; without it there are no hooks and this does nothing.
  const attached = document !== null;
  useEffect(() => {
    if (!attached) return;
    probeHooks()?.attach(docId, {
      probe: (steps) => native.current!.probe(steps),
      document: async () => (await native.current?.document()) ?? null,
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
      onDocument={({ nativeEvent }) => void received(nativeEvent)}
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
