import type { Backend, ToastOptions } from "@lydie/plugin-api";

// Says that the folder does not take what is written, as a failed save does: when it begins, and
// when the reason becomes another. Each page it is about says so itself (the editor's banner).
export function watchUnsaved(
  status: Pick<Backend["status"], "get" | "subscribe">,
  notify: (toast: ToastOptions) => void,
): () => void {
  let told: string | null = null;
  const look = () => {
    const reason = status.get().unsaved?.reason ?? null;
    if (reason === told) return;
    told = reason;
    if (reason) notify({ title: "Could not save", description: reason, kind: "error" });
  };
  look();
  return status.subscribe(look);
}
