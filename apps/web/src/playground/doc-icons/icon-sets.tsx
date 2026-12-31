import { CollectionItemIcon, DocumentThumbnailIcon } from "@lydie/plugin-api/ui";
import type { ReactNode } from "react";

export type IconKind = "page" | "parent" | "collection";

type IconProps = { kind: IconKind };

export type IconSet = {
  id: string;
  name: string;
  note: string;
  Icon: (props: IconProps) => ReactNode;
};

// Every drawing is on the 16 px box `DocIcon` centres its icon in.
function Svg({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={`size-4 shrink-0 ${className}`}>
      {children}
    </svg>
  );
}

function CurrentIcon({ kind }: IconProps) {
  return kind === "collection" ? (
    <CollectionItemIcon />
  ) : (
    <DocumentThumbnailIcon size="sm" showFoldDecoration={kind === "parent"} />
  );
}

const SHEET = "bg-paper shadow-surface";
const SHEET_LINE = "block h-0.5 shrink-0 rounded-xs bg-gray-950/30";

// What the app drew first: a sheet with a soft shadow, built from spans.
function BeforeIcon({ kind }: IconProps) {
  return (
    <span className="inline-flex size-4 shrink-0 items-center justify-center">
      {kind === "page" && (
        <span
          className={`flex aspect-[12/14] w-3.5 flex-col justify-center gap-px rounded-[2.5px] p-[2px] ${SHEET}`}
        >
          {[75, 60, 90, 65].map((width) => (
            <span key={width} className={SHEET_LINE} style={{ width: `${width}%` }} />
          ))}
        </span>
      )}
      {kind === "parent" && (
        <span className="relative block h-[15px] w-3.5">
          <span
            className={`absolute top-0 -right-px left-[2px] h-[10px] rounded-[2.5px] ${SHEET}`}
          />
          <span
            className={`absolute right-px bottom-0 left-0 flex h-[12px] flex-col justify-center gap-px rounded-[2.5px] p-[2px] ${SHEET}`}
          >
            {[75, 60, 90].map((width) => (
              <span key={width} className={SHEET_LINE} style={{ width: `${width}%` }} />
            ))}
          </span>
        </span>
      )}
      {kind === "collection" && (
        <span className={`flex size-3.5 flex-col overflow-hidden rounded-[3px] ${SHEET}`}>
          <span className="block h-[4px] shrink-0 border-b border-gray-950/25 bg-gray-950/10" />
          {[0, 1].map((row) => (
            <span key={row} className="flex grow border-b border-gray-950/25 last:border-b-0">
              <span className="block w-[5px] border-r border-gray-950/25" />
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

const PAGE_OUTLINE =
  "M4.75 1.75H9l3.75 3.75v7.25a1.5 1.5 0 0 1-1.5 1.5h-6.5a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5Z";
const PAGE_FOLD = "M9 1.75v2.5a1.25 1.25 0 0 0 1.25 1.25h2.5";
const PAGE_LINES = "M5.75 8.5h4.5M5.75 11h3";
const STACK_BACK = "M5.25 1.75h7a1.5 1.5 0 0 1 1.5 1.5v8.5";
const STACK_LINES = "M4.75 8h3.5M4.75 10.5h2.25";

function DuotoneIcon({ kind }: IconProps) {
  return (
    <Svg className="text-gray-950 opacity-60">
      <g stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round">
        {kind === "page" && (
          <>
            <path d={PAGE_OUTLINE} fill="currentColor" fillOpacity={0.16} />
            <path d={`${PAGE_FOLD}${PAGE_LINES}`} fill="none" />
          </>
        )}
        {kind === "parent" && (
          <>
            <path d={STACK_BACK} fill="none" />
            <rect
              x={2.25}
              y={4.25}
              width={8.5}
              height={10}
              rx={1.5}
              fill="currentColor"
              fillOpacity={0.16}
            />
            <path d={STACK_LINES} fill="none" />
          </>
        )}
        {kind === "collection" && (
          <>
            <rect x={2.25} y={2.75} width={11.5} height={10.5} rx={1.75} fill="none" />
            <path
              d="M2.25 6.5V4.5A1.75 1.75 0 0 1 4 2.75h8a1.75 1.75 0 0 1 1.75 1.75v2Z"
              fill="currentColor"
              fillOpacity={0.2}
            />
            <path d="M6.5 6.5v6.75" fill="none" />
          </>
        )}
      </g>
    </Svg>
  );
}

function SolidIcon({ kind }: IconProps) {
  return (
    <Svg className="text-gray-950 opacity-45">
      <g fill="currentColor" fillRule="evenodd">
        {kind === "page" && (
          <>
            <path d="M4.5 1.5h4.25v3.25a1.5 1.5 0 0 0 1.5 1.5H13V13a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13V3a1.5 1.5 0 0 1 1.5-1.5ZM5.5 8.25v1.25h5V8.25ZM5.5 11v1.25h3.25V11Z" />
            <path d="M10 1.9 12.6 4.5h-1.85a.75.75 0 0 1-.75-.75Z" fillOpacity={0.6} />
          </>
        )}
        {kind === "parent" && (
          <>
            <path
              d="M5 2.75A1.25 1.25 0 0 1 6.25 1.5h6.5A1.25 1.25 0 0 1 14 2.75v8A1.25 1.25 0 0 1 12.75 12H12V4.5A1.5 1.5 0 0 0 10.5 3H5Z"
              fillOpacity={0.55}
            />
            <path d="M3.5 4h6A1.5 1.5 0 0 1 11 5.5V13a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 2 13V5.5A1.5 1.5 0 0 1 3.5 4ZM4.25 8v1.25h4.5V8ZM4.25 10.75V12h3v-1.25Z" />
          </>
        )}
        {kind === "collection" && (
          <path d="M4 2.5h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM3.5 6.5v2.25h3V6.5ZM7.75 6.5v2.25h4.75V6.5ZM3.5 10v2h3v-2ZM7.75 10v2h4.75v-2Z" />
        )}
      </g>
    </Svg>
  );
}

// The page as a sheet, as now, but drawn on the pixel grid with a hairline in place of a shadow.
function PaperIcon({ kind }: IconProps) {
  return (
    <Svg>
      <g className="fill-paper stroke-gray-950/35" strokeWidth={1} strokeLinejoin="round">
        {kind === "page" && (
          <>
            <path d="M4.5 1.5H9L12.5 5v8.5a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z" />
            <path d="M9 1.5V4a1 1 0 0 0 1 1h2.5Z" className="fill-gray-950/10" stroke="none" />
            <path d="M9 1.5V4a1 1 0 0 0 1 1h2.5" fill="none" />
            <path d="M5.5 8.5h5M5.5 11.5h3" className="stroke-gray-950/25" strokeLinecap="round" />
          </>
        )}
        {kind === "parent" && (
          <>
            <rect x={5.5} y={1.5} width={8} height={10} rx={1} />
            <rect x={2.5} y={4.5} width={8} height={10} rx={1} />
            <path
              d="M4.5 8.5h4M4.5 11.5h2.5"
              className="stroke-gray-950/25"
              strokeLinecap="round"
            />
          </>
        )}
        {kind === "collection" && (
          <>
            <rect x={2.5} y={2.5} width={11} height={11} rx={1.5} />
            <path
              d="M2.5 6.5V4A1.5 1.5 0 0 1 4 2.5h8A1.5 1.5 0 0 1 13.5 4v2.5Z"
              className="fill-gray-950/10"
              stroke="none"
            />
            <path d="M3 6.5h10M3 10h10M6.5 7v6" fill="none" className="stroke-gray-950/25" />
          </>
        )}
      </g>
    </Svg>
  );
}

// The kind is also a colour: pages blue, collections green.
function TileIcon({ kind }: IconProps) {
  const collection = kind === "collection";
  return (
    <Svg className={collection ? "text-green-600" : "text-blue-600"}>
      {kind === "parent" ? (
        <>
          <path
            d="M4.5 1.5h7"
            stroke="currentColor"
            strokeOpacity={0.4}
            strokeWidth={1.5}
            strokeLinecap="round"
          />
          <rect
            x={1}
            y={3.5}
            width={14}
            height={11.5}
            rx={3.5}
            fill="currentColor"
            fillOpacity={0.16}
          />
        </>
      ) : (
        <rect x={1} y={1} width={14} height={14} rx={4} fill="currentColor" fillOpacity={0.16} />
      )}
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {kind === "page" && <path d="M4.75 5.5h6.5M4.75 8h6.5M4.75 10.5h4" />}
        {kind === "parent" && <path d="M4.75 7.75h6.5M4.75 10.75h4" />}
        {collection && (
          <>
            <rect x={4.25} y={4.25} width={7.5} height={7.5} rx={1.25} />
            <path d="M4.25 7.25h7.5M7.25 7.25v4.5" />
          </>
        )}
      </g>
    </Svg>
  );
}

// Drawn with the pen of the doodles and scribble avatars.
function DoodleIcon({ kind }: IconProps) {
  return (
    <Svg className="text-gray-950 opacity-65">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.15}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {kind === "page" && (
          <path d="M4.4 2.1c1.5-.2 3.1-.2 4.7-.1 1.2 1.1 2.3 2.2 3.3 3.5.2 2.8.1 5.5-.1 8.2-2.7.4-5.3.4-8 .1-.4-3.9-.3-7.8.1-11.7ZM9 2.2c-.1 1.2 0 2.3.2 3.3 1 .2 2 .2 3 .1M5.9 8.4c1.5-.3 3-.3 4.5 0M5.8 11c1-.2 2-.2 3.1 0" />
        )}
        {kind === "parent" && (
          <path d="M5.6 3.9c.1-.7.2-1.3.4-1.9 2.5-.3 5-.3 7.6 0 .3 3 .3 6 0 9-.7.2-1.5.3-2.3.3M2.6 4.4c2.7-.3 5.4-.3 8.2 0 .3 3.2.3 6.4 0 9.6-2.7.3-5.4.3-8.1 0-.4-3.2-.4-6.4-.1-9.6ZM4.5 8c1.3-.2 2.7-.2 4 0M4.5 10.7c.8-.2 1.7-.2 2.6 0" />
        )}
        {kind === "collection" && (
          <path d="M2.5 3.2c3.7-.4 7.4-.4 11.1 0 .3 3.2.3 6.4 0 9.6-3.7.4-7.4.4-11.1 0-.3-3.2-.3-6.4 0-9.6ZM2.6 6.6c3.6-.3 7.2-.3 10.9 0M2.5 9.7c3.7.2 7.3.2 11 0M6.4 6.6c-.2 2-.2 4.1 0 6.2" />
        )}
      </g>
    </Svg>
  );
}

export const ICON_SETS: IconSet[] = [
  {
    id: "current",
    name: "Current",
    note: "Outlines in the weight of the MingCute icons around them.",
    Icon: CurrentIcon,
  },
  {
    id: "before",
    name: "Before",
    note: "A sheet with a soft shadow and lines of text, built from spans.",
    Icon: BeforeIcon,
  },
  {
    id: "duotone",
    name: "Duotone",
    note: "The outlines with a soft fill.",
    Icon: DuotoneIcon,
  },
  {
    id: "solid",
    name: "Solid",
    note: "Filled glyphs with the detail cut out: the quietest, and the easiest to tell apart.",
    Icon: SolidIcon,
  },
  {
    id: "paper",
    name: "Paper",
    note: "Still a white sheet, but drawn on the pixel grid with a hairline and a folded corner.",
    Icon: PaperIcon,
  },
  {
    id: "tile",
    name: "Tile",
    note: "A tinted tile per kind: pages blue, collections green.",
    Icon: TileIcon,
  },
  {
    id: "doodle",
    name: "Doodle",
    note: "Drawn with the pen of the doodles and avatars.",
    Icon: DoodleIcon,
  },
];
