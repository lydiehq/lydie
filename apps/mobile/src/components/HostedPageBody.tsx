import { useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Share, StyleSheet, Text, View } from "react-native";

import { EditorFrame } from "@/components/EditorFrame";
import { FormButton } from "@/components/FormControls";
import { HostedEditor } from "@/components/HostedEditor";
import { Skeleton } from "@/components/Skeleton";
import { CommentsLine } from "@/components/threads/CommentsLine";
import { EditorCommentsContext } from "@/core/threads-editor";
import { useCommentsInEditor, usePageComments } from "@/core/threads-hooks";
import { bodyLine, useHostedBody } from "@/core/use-hosted-body";
import type { EditorWebViewRef } from "@/editor";
import { useTheme } from "@/theme";

type Props = {
  documentId: string;
  // The page's title and properties, above its text, and the pages in it, below.
  head: ReactNode;
  pages: ReactNode;
  onScrolled: (offset: number) => void;
};

// A hosted page with its text. Give it the page's id as its `key`.
export function HostedPageBody({ documentId, head, pages, onScrolled }: Props) {
  const { body, status } = useHostedBody(documentId);
  const { colors } = useTheme();
  const navigation = useNavigation();
  const editor = useRef<EditorWebViewRef>(null);
  const line = bodyLine(status);
  const comments = usePageComments(documentId);
  const inEditor = useCommentsInEditor(documentId, comments, status.kind === "ready");
  const shown = status.kind === "ready" || status.kind === "read-only";
  // A view that had a text and lost it is replaced by an empty one. The first is kept until its text
  // comes: another would be a second text view and engine for every page opened.
  const [hadText, setHadText] = useState(false);
  if (shown && !hadText) setHadText(true);

  // The slide starts before the view is removed, while it still answers.
  useEffect(() => {
    if (!body) return;
    const offs = (["transitionStart", "beforeRemove", "blur"] as const).map((event) =>
      navigation.addListener(event as "blur", () => void body.flush()),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [navigation, body]);

  return (
    <EditorFrame
      editor={editor}
      head={
        <>
          {head}
          <CommentsLine documentId={documentId} count={comments.threads.open.length} />
          {status.kind === "loading" ? <Skeleton /> : null}
          {line ? <Text style={[styles.line, { color: colors.secondary }]}>{line}</Text> : null}
          {body && status.kind === "error" ? (
            <View style={styles.retry}>
              <FormButton title="Try again" onPress={() => body.retry()} />
            </View>
          ) : null}
          {body && "unsent" in status && status.kind === "read-only" && status.unsent ? (
            <View style={styles.retry}>
              <FormButton
                title="Copy or share the text"
                onPress={() => void Share.share({ message: body.text() })}
              />
            </View>
          ) : null}
        </>
      }
      foot={pages}
      onScrolled={onScrolled}
    >
      {(framed) => (
        <EditorCommentsContext value={inEditor}>
          <HostedEditor
            key={hadText && !shown ? "none" : "text"}
            ref={editor}
            documentId={documentId}
            body={shown ? body : null}
            editable={status.kind === "ready"}
            framed={framed}
          />
        </EditorCommentsContext>
      )}
    </EditorFrame>
  );
}

const styles = StyleSheet.create({
  line: { fontSize: 15, lineHeight: 21, paddingHorizontal: 20, paddingBottom: 12 },
  retry: { paddingBottom: 12 },
});
