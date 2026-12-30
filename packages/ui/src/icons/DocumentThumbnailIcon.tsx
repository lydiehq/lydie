import clsx from "clsx";

type Props = {
  className?: string;
  size?: "sm" | "md" | "lg";
  // A page with pages inside: a shorter page with another behind it, up and to the right.
  showFoldDecoration?: boolean;
};

export function DocumentThumbnailIcon({
  className,
  showFoldDecoration = false,
  size = "md",
}: Props) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className={clsx(
        // Opacity on the drawing, not the colour, so strokes that cross do not show darker.
        "block shrink-0 text-gray-950 opacity-60",
        size === "lg" ? "size-5" : "size-4",
        className,
      )}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {showFoldDecoration ? (
          <>
            <path d="M5.25 1.75h7a1.5 1.5 0 0 1 1.5 1.5v8.5M4.75 8h3.5M4.75 10.5h2.25" />
            <rect x={2.25} y={4.25} width={8.5} height={10} rx={1.5} />
          </>
        ) : (
          <path d="M4.75 1.75H9l3.75 3.75v7.25a1.5 1.5 0 0 1-1.5 1.5h-6.5a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5ZM9 1.75v2.5a1.25 1.25 0 0 0 1.25 1.25h2.5M5.75 8.5h4.5M5.75 11h3" />
        )}
      </g>
    </svg>
  );
}
