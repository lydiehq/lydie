// A file dragged over the window but not onto something that takes it (the editor, the import
// dialog, a collection's file cell) is refused. Otherwise the browser opens the dropped file in
// place of the app. Whatever accepts files cancels the event first; this listens on the window,
// after everything else.

type FileDragEvent = Pick<DragEvent, "type" | "defaultPrevented" | "preventDefault"> & {
  dataTransfer: Pick<DataTransfer, "types" | "dropEffect"> | null;
};

export function draggingFiles(event: Pick<FileDragEvent, "dataTransfer">): boolean {
  return [...(event.dataTransfer?.types ?? [])].includes("Files");
}

export function refuseStrayFiles(event: FileDragEvent) {
  if (event.defaultPrevented || !draggingFiles(event)) return;
  event.preventDefault();
  // The pointer says the file cannot go here, and no drop follows.
  if (event.type === "dragover" && event.dataTransfer) event.dataTransfer.dropEffect = "none";
}

export function guardFileDrops(target: Pick<Window, "addEventListener" | "removeEventListener">) {
  target.addEventListener("dragover", refuseStrayFiles);
  target.addEventListener("drop", refuseStrayFiles);
  return () => {
    target.removeEventListener("dragover", refuseStrayFiles);
    target.removeEventListener("drop", refuseStrayFiles);
  };
}
