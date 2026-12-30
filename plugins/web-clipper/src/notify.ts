import type { AppApi } from "@lydie/plugin-api";

// An error toast for a failed write, with what went wrong as its text.
export function notifyError(app: AppApi, title: string) {
  return (error: unknown) =>
    app.notify({
      title,
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });
}
