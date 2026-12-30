// The messages between the native app and the editor's page in its WebView. Both sides import this
// file, so it has no DOM and no React Native. Every message is a JSON string carrying the version;
// each side validates what it receives.
import { z } from "zod/mini";

// Raise it when a message changes shape: a page and an app that do not match then refuse each
// other's messages (an `error`) instead of misreading them.
export const PROTOCOL_VERSION = 1;

const size = z.number().check(z.nonnegative());

// What native views cover of the WebView on each side, in px from its edges: a header over the
// page, the home indicator, the formatting toolbar, and the keyboard when the WebView runs on under
// it (the page does not count a keyboard twice that the system also takes off its viewport).
const insetsSchema = z.object({ top: size, right: size, bottom: size, left: size });
export type EditorInsets = z.infer<typeof insetsSchema>;

const colorSchemeSchema = z.enum(["light", "dark"]);
export type EditorColorScheme = z.infer<typeof colorSchemeSchema>;

// Block commands turn the block into that kind, or back into text when it already is one.
export const EDITOR_COMMANDS = [
  "bold",
  "italic",
  "strike",
  "code",
  "heading1",
  "heading2",
  "heading3",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "codeBlock",
  "indent",
  "outdent",
  "undo",
  "redo",
  "focus",
  "blur",
] as const;
export type EditorCommand = (typeof EDITOR_COMMANDS)[number];

const docId = z.string().check(z.minLength(1));

const toWebSchema = z.discriminatedUnion("type", [
  // Opens a document in the page, in place of the one that is open (whose unsaved edits are
  // reported first). No reload: one page is used for document after document.
  z.object({
    type: z.literal("init"),
    docId,
    markdown: z.string(),
    editable: z.boolean(),
    colorScheme: colorSchemeSchema,
    // The system's text size, 1 for the default.
    fontScale: z.number().check(z.positive()),
    insets: insetsSchema,
  }),
  // The open document's body changed elsewhere. Dropped when it is the editor's own save coming
  // back, or when there are unsaved edits (as in the web app, the next save wins).
  z.object({ type: z.literal("setContent"), docId, markdown: z.string() }),
  z.object({ type: z.literal("setEditable"), editable: z.boolean() }),
  z.object({
    type: z.literal("setAppearance"),
    colorScheme: colorSchemeSchema,
    fontScale: z.number().check(z.positive()),
  }),
  z.object({ type: z.literal("setInsets"), insets: insetsSchema }),
  z.object({ type: z.literal("command"), command: z.enum(EDITOR_COMMANDS) }),
  // Report unsaved edits now; answered by `flushed` with the same id, after any `change`.
  z.object({ type: z.literal("flush"), id: z.number() }),
]);
export type ToWebMessage = z.infer<typeof toWebSchema>;

const formatStateSchema = z.object({
  docId,
  focused: z.boolean(),
  marks: z.array(z.string()),
  // The block the selection is in, by the names of the block commands; also "paragraph",
  // "heading4", "callout", "toggle", …
  block: z.string(),
  hasSelection: z.boolean(),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  canIndent: z.boolean(),
  canOutdent: z.boolean(),
});
export type EditorFormatState = z.infer<typeof formatStateSchema>;

const target = {
  target: z.string(),
  heading: z.nullable(z.string()),
  blockId: z.nullable(z.string()),
};
const linkSchema = z.discriminatedUnion("kind", [
  // A Markdown link. `href` is as written: a web address, or a path to another note.
  z.object({ kind: z.literal("href"), href: z.string() }),
  // `[[target#heading]]`. An empty target is the open document.
  z.object({ kind: z.literal("wiki"), ...target }),
  // `![[target]]`: a file, a collection or a note shown in place.
  z.object({ kind: z.literal("embed"), ...target }),
]);
export type EditorLink = z.infer<typeof linkSchema>;

const toNativeSchema = z.discriminatedUnion("type", [
  // The editor is mounted and takes messages. Sent again after the page was reloaded, with
  // revisions starting over.
  z.object({ type: z.literal("ready") }),
  // The document of the last `init` is on screen.
  z.object({ type: z.literal("rendered"), docId }),
  // The new body. `revision` grows with every change the page reports, whatever the document.
  z.object({ type: z.literal("change"), docId, markdown: z.string(), revision: z.int() }),
  z.object({ type: z.literal("state"), state: formatStateSchema }),
  z.object({ type: z.literal("openLink"), docId, link: linkSchema }),
  z.object({ type: z.literal("flushed"), id: z.number() }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);
export type ToNativeMessage = z.infer<typeof toNativeSchema>;

export type Decoded<T> = { ok: true; message: T } | { ok: false; error: string };

export function encodeMessage(message: ToWebMessage | ToNativeMessage): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, ...message });
}

function decode<T>(schema: z.ZodMiniType<T>, data: unknown): Decoded<T> {
  if (typeof data !== "string") return { ok: false, error: "Message is not a string" };
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return { ok: false, error: "Message is not JSON" };
  }
  const version = (json as { v?: unknown } | null)?.v;
  if (version !== PROTOCOL_VERSION) {
    return {
      ok: false,
      error: `Message has version ${String(version)}, expected ${String(PROTOCOL_VERSION)}`,
    };
  }
  const result = schema.safeParse(json);
  if (result.success) return { ok: true, message: result.data };
  // Where it went wrong, never the value: that can be someone's document.
  const issue = result.error.issues[0];
  return {
    ok: false,
    error: `Invalid message at ${issue?.path.join(".") || "type"} (${issue?.code ?? "unknown"})`,
  };
}

export const decodeToWeb = (data: unknown): Decoded<ToWebMessage> => decode(toWebSchema, data);
export const decodeToNative = (data: unknown): Decoded<ToNativeMessage> =>
  decode(toNativeSchema, data);

// The address of a link that may be handed to the system (`Linking.openURL`), or null. Documents
// hold links from anywhere, so only these schemes leave the app.
export function externalUrl(link: EditorLink): string | null {
  if (link.kind !== "href") return null;
  const href = link.href.trim();
  return /^(?:https?:\/\/|mailto:|tel:)/i.test(href) ? href : null;
}
