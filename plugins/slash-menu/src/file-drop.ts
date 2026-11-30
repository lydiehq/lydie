// Files pasted or dropped into a page are uploaded and embedded where they land, as the slash
// menu's "Image or file" does (Notion's behaviour). A paste that carries text (from Word, a web
// page with an image in it) is left to the editor: its picture of the content is the copy.
import { dropPoint, Extension, Fragment, Plugin, PluginKey, Slice } from "@lydie/plugin-api/editor";
import type { Editor } from "@lydie/plugin-api/editor";

export type FileDropOptions = {
  // Uploads the files and embeds them at `at` (a document position) in `editor`.
  upload: (editor: Editor, files: readonly File[], at: number) => void;
};

export function filesOf(transfer: Pick<DataTransfer, "files"> | null | undefined): File[] {
  return transfer ? [...transfer.files] : [];
}

// Whether a clipboard's HTML holds text, not only images. Style sheets, scripts and comments
// (Word's HTML is mostly those) are not text.
export function htmlHasText(html: string): boolean {
  if (!html) return false;
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;/gi, " ");
  return text.trim() !== "";
}

// A paste whose files are the content: files, and no HTML with text alongside them. A plain-text
// part alone does not count (a file copied in the Finder brings its name as text).
export function pasteIsFiles(transfer: DataTransfer | null | undefined): boolean {
  if (!transfer || filesOf(transfer).length === 0) return false;
  return !htmlHasText(transfer.getData("text/html"));
}

export function fileDrop(options: FileDropOptions) {
  return Extension.create({
    name: "fileDrop",
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: new PluginKey("fileDrop"),
          props: {
            handlePaste(view, event) {
              if (!view.editable || !pasteIsFiles(event.clipboardData)) return false;
              event.preventDefault();
              options.upload(editor, filesOf(event.clipboardData), view.state.selection.from);
              return true;
            },
            handleDrop(view, event, _slice, moved) {
              if (moved || !view.editable) return false;
              const files = filesOf(event.dataTransfer);
              if (files.length === 0) return false;
              const found = view.posAtCoords({ left: event.clientX, top: event.clientY });
              const { doc, schema } = view.state;
              let at = found?.pos ?? doc.content.size;
              // Over a line of text: before it in its upper half, after it in its lower half (as
              // Notion does; ProseMirror's own rule goes by the half of the text, left or right).
              const $at = doc.resolve(at);
              if ($at.parent.isTextblock && $at.depth > 0) {
                const box = (
                  view.nodeDOM($at.before()) as HTMLElement | null
                )?.getBoundingClientRect();
                if (box) at = event.clientY > box.top + box.height / 2 ? $at.end() : $at.start();
              }
              // Between blocks, where an embed fits.
              const embed = schema.nodes.embed?.create({ target: "file" });
              if (embed) at = dropPoint(doc, at, new Slice(Fragment.from(embed), 0, 0)) ?? at;
              options.upload(editor, files, at);
              return true;
            },
          },
        }),
      ];
    },
  });
}
