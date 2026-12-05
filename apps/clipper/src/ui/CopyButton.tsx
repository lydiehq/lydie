import { Button, CheckRegular, Copy2Regular } from "@lydie/ui";

import type { CopyStatus } from "./copy-action.ts";
import { COPY_HOTKEYS, useCopyAction } from "./copy-action.ts";

type Props = {
  status: CopyStatus;
  onPress: () => void;
  variant?: "primary" | "secondary" | "ghost";
};

const LAYER = "inline-flex items-center justify-center gap-1.5 [grid-area:1/1]";

// "Copy as Markdown", then "Copied" for a moment, at the same width.
export function CopyButton({ status, onPress, variant = "ghost" }: Props) {
  const copied = status === "copied";
  return (
    <>
      <Button
        size="sm"
        variant={variant}
        isPending={status === "copying"}
        onPress={onPress}
        tooltip="Copy with its properties, to paste anywhere"
        tooltipOptions={{ hotkeys: COPY_HOTKEYS }}
      >
        <span className="grid">
          <span className={`${LAYER} ${copied ? "invisible" : ""}`}>
            <Copy2Regular aria-hidden className="size-3.5" />
            Copy as Markdown
          </span>
          <span className={`${LAYER} ${copied ? "" : "invisible"}`}>
            <CheckRegular aria-hidden className="size-3.5" />
            Copied
          </span>
        </span>
      </Button>
      <output className="sr-only">{copied ? "Copied as Markdown" : ""}</output>
    </>
  );
}

// The button with its own copy action, for a form whose main action is something else.
export function CopyAsMarkdown({
  text,
  onError,
}: {
  text: () => Promise<string>;
  onError?: (message: string | null) => void;
}) {
  const { status, copy } = useCopyAction(text, onError);
  return <CopyButton status={status} onPress={copy} />;
}
