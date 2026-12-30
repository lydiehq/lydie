import { MARK_PATH } from "@lydie/plugin-api/ui";
import { useId } from "react";

// An avatar is a picture: literal colours, the same in both themes.
export const COLORS = [
  { id: "ink", name: "Ink", color: "#2b2e36" },
  { id: "navy", name: "Navy", color: "#2f4f8a" },
  { id: "forest", name: "Forest", color: "#2f6b53" },
  { id: "oxblood", name: "Oxblood", color: "#8c333d" },
  { id: "terracotta", name: "Terracotta", color: "#d0643f" },
  { id: "mustard", name: "Mustard", color: "#e0a93a" },
  { id: "sky", name: "Sky", color: "#5b9bd5" },
  { id: "lilac", name: "Lilac", color: "#8f7bd0" },
  { id: "rose", name: "Rose", color: "#e07f93" },
  { id: "sand", name: "Sand", color: "#d8c6a3" },
] as const;

export type Avatar = { color: string };

type Options = {
  band?: boolean;
  // How much of the icon the cover takes, across and down: the rest shows the pages under it.
  cover?: [number, number];
};

export type IconStyle = { id: string; name: string; note: string; options: Options };

const shade = (color: string, amount: number) => `color-mix(in oklab, ${color}, black ${amount}%)`;
const tint = (color: string, amount: number) => `color-mix(in oklab, ${color}, white ${amount}%)`;

function luminance(hex: string): number {
  const channel = (at: number) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

const SQUIRCLE = (() => {
  const points: string[] = [];
  for (let i = 0; i < 96; i++) {
    const t = (i / 96) * Math.PI * 2;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = 50 + 50 * Math.sign(c) * Math.abs(c) ** (2 / 4.6);
    const y = 50 + 50 * Math.sign(s) * Math.abs(s) ** (2 / 4.6);
    points.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return `M${points.join("L")}Z`;
})();

const STITCH = "translate(50 50) scale(0.915) translate(-50 -50)";
const MARK = "translate(50 50) scale(0.38) translate(-50 -50)";
const PAGES = "#efe8d8";

function Cover({ id, color, band }: { id: string; color: string; band: boolean }) {
  const thread = luminance(color) > 0.4 ? shade(color, 30) : "#efe6d0";
  const stitches = (stroke: string, opacity: number) => (
    <path
      d={SQUIRCLE}
      transform={STITCH}
      fill="none"
      strokeWidth={1}
      strokeDasharray="3 2.6"
      strokeLinecap="round"
      opacity={opacity}
      style={{ stroke }}
    />
  );
  return (
    <>
      <rect width={100} height={100} fill={`url(#${id}bg)`} />
      <rect width={15} height={100} fill="rgb(0 0 0 / 0.13)" />
      <rect x={15} width={1} height={100} fill="rgb(0 0 0 / 0.26)" />
      <rect x={16} width={0.8} height={100} fill="rgb(255 255 255 / 0.14)" />
      <g transform="translate(0 0.6)">{stitches("#000", 0.2)}</g>
      {stitches(thread, 0.6)}
      <g transform="translate(0.5 0.8)">
        <path d={MARK_PATH} transform={MARK} fill="rgb(255 255 255 / 0.2)" />
      </g>
      <path d={MARK_PATH} transform={MARK} style={{ fill: shade(color, 30) }} />
      {band && (
        <>
          <rect x={79} width={1} height={100} fill="rgb(0 0 0 / 0.14)" />
          <rect x={86} width={3.2} height={100} fill={`url(#${id}cast)`} />
          <rect x={80} width={6} height={100} fill={`url(#${id}band)`} />
          <rect x={80} width={6} height={100} fill={`url(#${id}rib)`} />
        </>
      )}
    </>
  );
}

export const ICON_STYLES: IconStyle[] = [
  {
    id: "flat",
    name: "Flat",
    note: "The cover alone, seen straight on.",
    options: {},
  },
  {
    id: "pages",
    name: "Pages",
    note: "The notebook seen a little from its corner: pages along the right and the bottom.",
    options: { cover: [0.94, 0.94] },
  },
  {
    id: "pages-below",
    name: "Pages below",
    note: "What the app draws. Seen a little from above: the pages show under the cover's bottom edge.",
    options: { cover: [1, 0.93] },
  },
  {
    id: "thick",
    name: "Thick",
    note: "The same with more pages.",
    options: { cover: [1, 0.88] },
  },
  {
    id: "pages-no-band",
    name: "Pages, no band",
    note: "Pages below, without the elastic.",
    options: { cover: [1, 0.93], band: false },
  },
];

export function NotebookIcon({
  style,
  avatar,
  size,
}: {
  style: IconStyle;
  avatar: Avatar;
  size: number;
}) {
  const id = useId();
  const color = (COLORS.find((c) => c.id === avatar.color) ?? COLORS[0]).color;
  const { band = true, cover } = style.options;
  const [sx, sy] = cover ?? [1, 1];
  const between = (t: number) => `scale(${sx + (1 - sx) * t} ${sy + (1 - sy) * t})`;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className="block shrink-0">
      <defs>
        <clipPath id={`${id}s`}>
          <path d={SQUIRCLE} />
        </clipPath>
        <linearGradient id={`${id}bg`} x1={0} y1={0} x2={0} y2={1}>
          <stop offset={0} style={{ stopColor: tint(color, 3) }} />
          <stop offset={1} style={{ stopColor: shade(color, 8) }} />
        </linearGradient>
        <linearGradient id={`${id}band`} x1={0} y1={0} x2={1} y2={0}>
          {[0, 0.5, 1].map((offset) => (
            <stop
              key={offset}
              offset={offset}
              style={{ stopColor: shade(color, offset === 0.5 ? 18 : 34) }}
            />
          ))}
        </linearGradient>
        <linearGradient id={`${id}cast`} x1={0} y1={0} x2={1} y2={0}>
          <stop offset={0} stopColor="#000" stopOpacity={0.2} />
          <stop offset={1} stopColor="#000" stopOpacity={0} />
        </linearGradient>
        <pattern id={`${id}rib`} width={2} height={1.7} patternUnits="userSpaceOnUse">
          <rect width={2} height={0.55} fill="rgb(0 0 0 / 0.1)" />
        </pattern>
      </defs>
      <g clipPath={`url(#${id}s)`}>
        {cover && (
          <>
            <rect width={100} height={100} style={{ fill: shade(color, 42) }} />
            <path d={SQUIRCLE} transform={between(0.8)} fill={PAGES} />
            {[0.28, 0.54].map((t) => (
              <path
                key={t}
                d={SQUIRCLE}
                transform={between(t)}
                fill="none"
                stroke="rgb(0 0 0 / 0.16)"
                strokeWidth={0.5}
              />
            ))}
            <path
              d={SQUIRCLE}
              transform={`translate(${sx < 1 ? 0.8 : 0} 1) scale(${sx} ${sy})`}
              fill="rgb(0 0 0 / 0.3)"
            />
          </>
        )}
        <g transform={`scale(${sx} ${sy})`} clipPath={`url(#${id}s)`}>
          <Cover id={id} color={color} band={band} />
        </g>
        {cover && band && (
          <>
            <rect
              x={80 * sx}
              y={100 * sy - 2}
              width={6 * sx}
              height={100}
              fill={`url(#${id}band)`}
            />
            <rect
              x={80 * sx}
              y={100 * sy - 0.5}
              width={6 * sx}
              height={100}
              fill="rgb(0 0 0 / 0.22)"
            />
          </>
        )}
      </g>
      <path d={SQUIRCLE} fill="none" stroke="rgb(0 0 0 / 0.14)" strokeWidth={100 / size} />
    </svg>
  );
}
