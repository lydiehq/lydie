import type { CreatedRow } from "@/core/collection";
import { toasts } from "@/core/toast";

export function sayWithoutText({ withoutText }: CreatedRow) {
  if (withoutText)
    toasts.show({
      message: "Made from the template, without its text",
      detail: "Add it on the web.",
    });
}
