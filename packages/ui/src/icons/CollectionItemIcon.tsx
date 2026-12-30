import clsx from "clsx";

// A collection: a small table, a header row over two columns, in DocumentThumbnailIcon's line.
export function CollectionItemIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className={clsx("block size-4 shrink-0 text-gray-950 opacity-60", className)}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x={2.25} y={2.75} width={11.5} height={10.5} rx={1.75} />
        <path d="M2.25 6.5h11.5M6.5 6.5v6.75" />
      </g>
    </svg>
  );
}
