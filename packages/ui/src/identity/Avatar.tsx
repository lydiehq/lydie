import clsx from "clsx";
import { useId } from "react";
import type { CSSProperties } from "react";

import { AGENT_MARKS } from "./agent-marks";
import type { AgentMark } from "./agent-marks";
import { MARK_PATH, SQUIRCLE_PATH } from "./cut";
import { useImageUrlOrPending } from "./image-url";
import { NotebookIcon } from "./Notebook";
import { isNotebookImage } from "./notebooks";
import { ScribbleIcon } from "./Scribble";
import { agentScribbleFor, SCRIBBLE_PAPER, scribbleOutline } from "./scribbles";

// Who did something, at a glance: the shape says what kind of thing it is (a person is a circle, a
// place a squircle), the drawing who it is (people get doodles, places a notebook, agents a
// sparkle, Lydie itself is its mark in its green).

type GlyphProps = { size: number; className?: string | undefined };

// The Lydie mark in the current text colour.
export function LydieMark({ size = 16, className }: Partial<GlyphProps>) {
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      aria-hidden
      className={clsx("shrink-0", className)}
    >
      <path d={MARK_PATH} fill="currentColor" />
    </svg>
  );
}

type AvatarProps = {
  // Stable for the person (their user id), so they look the same everywhere.
  seed: string;
  image?: string | null | undefined;
  size?: number;
  className?: string | undefined;
  style?: CSSProperties | undefined;
};

// A person: their picture, or a doodle in their pen on a round scrap of paper. Blank paper while
// the picture loads, so nobody shows as a doodle first.
export function Avatar({ seed, image, size = 32, className, style }: AvatarProps) {
  const src = useImageUrlOrPending(image);
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        className={clsx("shrink-0 rounded-full object-cover", className)}
        style={style}
      />
    );
  }
  return (
    <span data-avatar className={clsx("inline-flex shrink-0", className)} style={style}>
      {src === undefined ? (
        <BlankPaper size={size} />
      ) : (
        <ScribbleIcon seed={seed} size={size} shape="circle" />
      )}
    </span>
  );
}

function BlankPaper({ size }: { size: number }) {
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      aria-hidden
      className="shrink-0"
    >
      <path d={scribbleOutline("circle")} fill={SCRIBBLE_PAPER} />
    </svg>
  );
}

type BotAvatarProps = {
  // Stable for the app (its client name or id), so every Claude looks the same.
  seed: string;
  // The app's own logo, when it registered one.
  logo?: string | null | undefined;
  // A mark we have for the app, when it registered no logo.
  mark?: AgentMark | null | undefined;
  // The person it acted for, as a small badge in the corner.
  behalf?: { seed: string; image?: string | null | undefined } | null | undefined;
  size?: number;
  className?: string | undefined;
};

// An agent acting in the workspace (an MCP client, an API token, the CLI): its logo, its mark in
// the brand's colour on the people's paper, or a hand-drawn sparkle in its own pen on that paper.
// With `behalf`, the person it worked for sits in a cut-out at the bottom right.
export function BotAvatar({ seed, logo, mark, behalf, size = 32, className }: BotAvatarProps) {
  const logoSrc = useImageUrlOrPending(logo);
  const badge = Math.max(10, Math.round(size * 0.5));
  // The badge hangs a little off the corner; the cut-out leaves a gap of about 1.5 px round it.
  const overhang = Math.round(badge * 0.18);
  const centre = size - badge / 2 + overhang;
  const cut: CSSProperties | undefined = behalf
    ? {
        maskImage: `radial-gradient(circle at ${centre}px ${centre}px, transparent ${badge / 2 + 1.5}px, #000 ${badge / 2 + 2}px)`,
        WebkitMaskImage: `radial-gradient(circle at ${centre}px ${centre}px, transparent ${badge / 2 + 1.5}px, #000 ${badge / 2 + 2}px)`,
      }
    : undefined;
  return (
    <span
      data-bot-avatar
      className={clsx("relative inline-flex shrink-0", className)}
      style={{ width: size, height: size }}
    >
      <span className="inline-flex" style={cut}>
        {logoSrc ? (
          <img
            src={logoSrc}
            alt=""
            width={size}
            height={size}
            className="rounded-full bg-elevated object-cover"
          />
        ) : logoSrc === undefined ? (
          <BlankPaper size={size} />
        ) : mark ? (
          <MarkOnPaper mark={mark} size={size} />
        ) : (
          <ScribbleIcon choice={agentScribbleFor(seed)} size={size} shape="circle" />
        )}
      </span>
      {behalf && (
        <Avatar
          seed={behalf.seed}
          image={behalf.image}
          size={badge}
          style={{ position: "absolute", right: -overhang, bottom: -overhang }}
        />
      )}
    </span>
  );
}

function MarkOnPaper({ mark, size }: { mark: AgentMark; size: number }) {
  const { color, path } = AGENT_MARKS[mark];
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      aria-hidden
      data-agent-mark={mark}
      className="shrink-0"
    >
      <path d={scribbleOutline("circle")} fill={SCRIBBLE_PAPER} />
      <path d={path} fill={color} transform="translate(23 23) scale(2.25)" />
    </svg>
  );
}

// Lydie itself (sync, restores, its own housekeeping): the mark in white on the brand's green.
export function LydieAvatar({ size = 32, className }: Partial<GlyphProps>) {
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      aria-hidden
      data-lydie-avatar
      className={clsx("shrink-0", className)}
    >
      <circle cx={50} cy={50} r={50} fill="#4c9e80" />
      <path d={MARK_PATH} fill="#fff" transform="translate(50 50) scale(0.6) translate(-50 -50)" />
    </svg>
  );
}

// A place (a workspace, a teamspace): its picture, or a notebook in the place's colour.
export function SpaceIcon({
  seed,
  image,
  size = 20,
  className,
}: Partial<GlyphProps> & { seed: string; image?: string | null | undefined }) {
  const clip = `space-${useId().replace(/[^\w-]/g, "")}`;
  if (isNotebookImage(image)) {
    return (
      <img
        src={image}
        alt=""
        width={size}
        height={size}
        draggable={false}
        className={clsx("shrink-0", className)}
        style={{ width: size, height: size }}
      />
    );
  }
  if (image) {
    // Cut to the squircle in SVG: CSS `clip-path: path()` does not scale with the size.
    return (
      <svg
        viewBox="0 0 100 100"
        width={size}
        height={size}
        style={{ width: size, height: size }}
        aria-hidden
        className={clsx("shrink-0", className)}
      >
        <clipPath id={clip}>
          <path d={SQUIRCLE_PATH} />
        </clipPath>
        <image
          href={image}
          width={100}
          height={100}
          preserveAspectRatio="xMidYMid slice"
          clipPath={`url(#${clip})`}
        />
      </svg>
    );
  }
  return <NotebookIcon seed={seed} size={size} className={className} />;
}
