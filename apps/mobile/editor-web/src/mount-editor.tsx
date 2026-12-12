import { defaultSlashItems, LydieEditor } from "@lydie/editor";
import type { Editor } from "@lydie/editor";
import { createRoot } from "react-dom/client";

import { decodeToWeb } from "../../src/editor/protocol.ts";
import type { ToNativeMessage, ToWebMessage } from "../../src/editor/protocol.ts";
import { formatState, runCommand } from "./commands.ts";
import { createDocumentSession, messageOf } from "./document-session.ts";
import { watchLinks } from "./links.ts";
import { CaretRoom, setAppearance, setInsets, watchViewport } from "./viewport.ts";

export type Post = (message: ToNativeMessage) => void;

// Columns stack on a phone: nothing to make them for.
const slashItems = defaultSlashItems.filter((item) => item.group !== "Layout");

// Once the browser has painted what is in the DOM now. A WebView that is not on screen gets no
// frames, so it does not wait for them for long.
function afterPaint(run: () => void) {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    run();
  };
  requestAnimationFrame(() => setTimeout(once));
  setTimeout(once, 100);
}

function connect(editor: Editor, root: HTMLElement, post: Post): () => void {
  const session = createDocumentSession(editor, post);

  // Once per turn, and only what changed: the toolbar does not follow every key.
  let queued = false;
  let last = "";
  const postState = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      const docId = session.docId();
      if (docId === null || editor.isDestroyed) return;
      const state = formatState(editor, docId);
      const key = JSON.stringify(state);
      if (key === last) return;
      last = key;
      post({ type: "state", state });
    });
  };
  editor.on("transaction", postState);
  editor.on("focus", postState);
  editor.on("blur", postState);

  const handle = (message: ToWebMessage) => {
    switch (message.type) {
      case "init": {
        const { docId } = message;
        setAppearance(message.colorScheme, message.fontScale);
        if (docId !== session.docId()) editor.view.dom.blur();
        session.open(docId, message.markdown);
        editor.setEditable(message.editable, false);
        setInsets(editor, message.insets);
        window.scrollTo(0, 0);
        postState();
        afterPaint(() => {
          if (session.docId() === docId) post({ type: "rendered", docId });
        });
        return;
      }
      case "setContent":
        return session.setContent(message.docId, message.markdown);
      case "setEditable":
        if (!message.editable) session.flush();
        return editor.setEditable(message.editable, false);
      case "setAppearance":
        return setAppearance(message.colorScheme, message.fontScale);
      case "setInsets":
        return setInsets(editor, message.insets);
      case "command":
        return runCommand(editor, message.command);
      case "flush":
        session.flush();
        return post({ type: "flushed", id: message.id });
    }
  };

  const onMessage = (event: Event) => {
    const decoded = decodeToWeb((event as MessageEvent<unknown>).data);
    if (!decoded.ok) return post({ type: "error", message: decoded.error });
    try {
      handle(decoded.message);
    } catch (error) {
      post({ type: "error", message: `${decoded.message.type}: ${messageOf(error)}` });
    }
  };
  // react-native-webview sends to the window on iOS and to the document on Android.
  window.addEventListener("message", onMessage);
  document.addEventListener("message", onMessage);

  const onHide = () => {
    if (document.visibilityState === "hidden") session.flush();
  };
  window.addEventListener("pagehide", session.flush);
  document.addEventListener("visibilitychange", onHide);

  const stopLinks = watchLinks(root, (link) => {
    const docId = session.docId();
    if (docId !== null) post({ type: "openLink", docId, link });
  });
  const stopViewport = watchViewport(editor);

  post({ type: "ready" });
  return () => {
    window.removeEventListener("message", onMessage);
    document.removeEventListener("message", onMessage);
    window.removeEventListener("pagehide", session.flush);
    document.removeEventListener("visibilitychange", onHide);
    stopLinks();
    stopViewport();
  };
}

// Mounts an empty editor at once; documents come with `init` and are swapped in its state, so the
// page can be kept and reused.
export function mountEditor(root: HTMLElement, post: Post): { unmount(): void } {
  let disconnect: (() => void) | undefined;
  const react = createRoot(root, {
    onUncaughtError: (error) => post({ type: "error", message: messageOf(error) }),
  });
  react.render(
    <LydieEditor
      aria-label="Page"
      className="grow"
      placeholder="Write something, or type / for blocks"
      slashItems={slashItems}
      extensions={[CaretRoom]}
      onCreate={(editor) => {
        disconnect?.();
        disconnect = connect(editor, root, post);
      }}
    />,
  );
  return {
    unmount() {
      disconnect?.();
      react.unmount();
    },
  };
}
