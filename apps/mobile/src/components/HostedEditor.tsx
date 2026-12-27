import { useEffect, useImperativeHandle, useRef } from "react";
import type { Ref } from "react";
import { StyleSheet } from "react-native";

import { PLACEHOLDER } from "@/components/EditorFrame";
import type { FramedEditor } from "@/components/EditorFrame";
import type { AttachedView, HostedBody } from "@/core/hosted-body";
import { useCore } from "@/core/react";
import type { EditorWebViewRef } from "@/editor";
import { answerImage, PlumeNativeView, replicaOf } from "@/editor/plume-native";
import type { NativeRef } from "@/editor/plume-native";
import { probeHooks } from "@/editor/plume-probe-hooks";
import { toEditorLink, toFormatState, toPlumeCommand } from "@/editor/plume-session";

export type HostedEditorProps = {
  ref?: Ref<EditorWebViewRef>;
  documentId: string;
  // The text to edit. Null while there is none to show: the view is then empty and only scrolls
  // what stands around it. Give the component another `key` when a text it showed goes.
  body: HostedBody | null;
  // Whether the text view takes input, once the page is open in it: until then the native view takes
  // none whatever this says.
  editable: boolean;
  framed: FramedEditor;
};

// The native editor of a hosted page (AGENTS.md, "The editor of hosted pages").
export function HostedEditor({ ref, documentId, body, editable, framed }: HostedEditorProps) {
  const { hosted } = useCore();
  const native = useRef<NativeRef>(null);
  const attached = useRef<AttachedView | null>(null);

  const handle: EditorWebViewRef = {
    command(command) {
      const { name, args } = toPlumeCommand(command);
      void native.current?.command(name, args);
    },
    complete: async (command, args) => (await native.current?.complete(command, args)) ?? false,
    run: async (command, args = null) => (await native.current?.command(command, args)) ?? false,
    find: async (request) => native.current?.find(request),
    flush: async () => {
      await body?.flush();
    },
  };
  useImperativeHandle(ref, () => handle);
  const latest = useRef(handle);
  useEffect(() => {
    latest.current = handle;
  });

  useEffect(() => {
    const view = native.current;
    if (!view) return;
    probeHooks()?.mounted?.(documentId, view);
    if (!body) return;
    // It may have gone since this was rendered; the next render says so.
    const { kind } = body.status.get();
    if (kind !== "ready" && kind !== "read-only") return;
    const showing = () =>
      probeHooks()?.attach(documentId, {
        probe: (steps) => view.probe(steps),
        document: async () => null,
        handle: {
          command: (command) => latest.current.command(command),
          flush: () => latest.current.flush(),
          complete: (command, args) => latest.current.complete!(command, args),
        },
      });
    const attachment = body.attach(replicaOf(view, documentId, showing));
    attached.current = attachment;
    return () => {
      attached.current = null;
      attachment.detach().catch((error: unknown) => console.warn("Closing the editor", error));
    };
  }, [body, documentId]);

  return (
    <PlumeNativeView
      ref={native}
      insets={framed.insets}
      beside={framed.beside}
      editable={editable && body !== null}
      placeholder={body && editable ? PLACEHOLDER : undefined}
      onYjs={({ nativeEvent }) => attached.current?.received(nativeEvent)}
      onFind={({ nativeEvent }) => framed.onFind(nativeEvent.report)}
      onFindAsked={framed.onFindAsked}
      pastesImages={framed.onPasteImages !== undefined}
      onPasteImages={({ nativeEvent }) => framed.onPasteImages?.(nativeEvent.uris)}
      onError={({ nativeEvent }) => {
        probeHooks()?.error(nativeEvent.message);
        console.error("Editor:", nativeEvent.message);
        attached.current?.failed(nativeEvent.message);
      }}
      onImage={(event) => void answerImage(native.current, hosted?.resolveImage, event)}
      onTypeahead={({ nativeEvent: { trigger, query } }) =>
        framed.onTypeahead(trigger ? { trigger, query } : null)
      }
      onState={({ nativeEvent }) => framed.onState(toFormatState(nativeEvent))}
      onScrolled={({ nativeEvent }) => framed.onScrolled(nativeEvent.y, nativeEvent.end)}
      onOpenLink={({ nativeEvent }) => {
        const link = toEditorLink(nativeEvent.type, nativeEvent.attrs);
        if (link) framed.onOpenLink(link, nativeEvent.id);
      }}
      style={styles.editor}
    />
  );
}

const styles = StyleSheet.create({ editor: { flex: 1 } });
