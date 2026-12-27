import { toasts } from "@/core/toast";

export const alertFailure = (title: string) => (error: unknown) =>
  toasts.show({
    message: title,
    detail: error instanceof Error ? error.message : String(error),
    kind: "error",
  });
