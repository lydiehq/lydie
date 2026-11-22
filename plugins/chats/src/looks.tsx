// How each agent's caret looks: its colour, and the small figure that sits on top of the bar.
// The figures are our own drawings, on a pixel grid.
import type { ReactNode } from "react";

export type Look = { color: string; figure: ReactNode };

// A figure from rows of a pixel grid: "X" is a pixel, "o" an eye (which blinks), "l" and "r" the
// two pairs of legs (which step in turn while the agent writes).
function Pixels({ rows, size = 2 }: { rows: string[]; size?: number }) {
  const width = Math.max(...rows.map((row) => row.length));
  const cells = rows.flatMap((row, y) =>
    row.split("").flatMap((cell, x) => (cell === "." || cell === " " ? [] : [{ cell, x, y }])),
  );
  const part = (kind: string, className?: string) => (
    <g className={className}>
      {cells
        .filter(({ cell }) => cell === kind)
        .map(({ x, y }) => (
          <rect key={`${x},${y}`} x={x} y={y} width={1.02} height={1.02} />
        ))}
    </g>
  );
  return (
    <svg
      aria-hidden
      width={width * size}
      height={rows.length * size}
      viewBox={`0 0 ${width} ${rows.length}`}
      shapeRendering="crispEdges"
      fill="currentColor"
      className="block overflow-visible"
    >
      {part("X")}
      {part("l", "lydie-caret-step")}
      {part("r", "lydie-caret-step lydie-caret-step-late")}
      <g fill="var(--color-gray-950)" className="lydie-caret-blink">
        {cells
          .filter(({ cell }) => cell === "o")
          .map(({ x, y }) => (
            <rect key={`${x},${y}`} x={x} y={y} width={1.02} height={1.02} />
          ))}
      </g>
    </svg>
  );
}

// A small crab-like critter for Claude Code, in Claude's orange.
const CRITTER = [
  "..XXXXXXX..",
  ".XXXXXXXXX.",
  ".XXoXXXoXX.",
  "XXXXXXXXXXX",
  ".XXXXXXXXX.",
  ".XXXXXXXXX.",
  ".l.r...l.r.",
];

// A terminal prompt for Codex.
const PROMPT = [
  "XXXXXXXXX",
  "X.......X",
  "X.X.....X",
  "X..X....X",
  "X.X..XX.X",
  "X.......X",
  "XXXXXXXXX",
];

// A four-pointed spark for Gemini.
const SPARK = [
  "....X....",
  "....X....",
  "...XXX...",
  ".XXXXXXX.",
  "XXXXXXXXX",
  ".XXXXXXX.",
  "...XXX...",
  "....X....",
  "....X....",
];

// Square brackets for OpenCode.
const BRACKETS = [
  "XXX...XXX",
  "X.......X",
  "X.......X",
  "X..o.o..X",
  "X.......X",
  "X.......X",
  "XXX...XXX",
];

// Anyone else: a small face.
const FACE = [".XXXXX.", "XXXXXXX", "XoXXXoX", "XXXXXXX", ".XXXXX."];

const LOOKS: Record<string, Look> = {
  "claude-code": { color: "#D97757", figure: <Pixels rows={CRITTER} /> },
  codex: { color: "#10A37F", figure: <Pixels rows={PROMPT} /> },
  gemini: { color: "#4C8DF6", figure: <Pixels rows={SPARK} /> },
  opencode: { color: "#6B7280", figure: <Pixels rows={BRACKETS} /> },
};

const OTHER: Look = { color: "#6366F1", figure: <Pixels rows={FACE} /> };

export const lookOf = (agentId: string): Look => LOOKS[agentId] ?? OTHER;
