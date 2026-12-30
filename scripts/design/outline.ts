// Outlines for a font from SVG artwork: lines and cubic curves only, which is what CFF draws.
export type Point = readonly [x: number, y: number];
export type Contour = {
  start: Point;
  // One point is a line, three are a curve.
  segments: (readonly [Point] | readonly [Point, Point, Point])[];
};

const ARGUMENTS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };

function tokens(d: string): { command: string; values: number[] }[] {
  const out: { command: string; values: number[] }[] = [];
  for (const [, command = "", rest = ""] of d.matchAll(/([MLHVCSQTAZ])([^MLHVCSQTAZ]*)/gi)) {
    const count = ARGUMENTS[command.toUpperCase()] ?? 0;
    const number = /[\s,]*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)/iy;
    const flag = /[\s,]*([01])/y;
    const values: number[] = [];
    let at = 0;
    while (at < rest.trimEnd().length) {
      // An arc's two flags may be written with nothing after them ("0 01.5.5").
      const pattern = count === 7 && [3, 4].includes(values.length % 7) ? flag : number;
      pattern.lastIndex = at;
      const found = pattern.exec(rest);
      if (!found) throw new Error(`Unreadable path near "${rest.slice(at)}"`);
      values.push(Number(found[1]));
      at = pattern.lastIndex;
    }
    if (count === 0 ? values.length > 0 : values.length === 0 || values.length % count !== 0)
      throw new Error(`"${command}" with ${values.length} values`);
    out.push({ command, values });
  }
  return out;
}

// The last control point, which the shorthand curves mirror.
type Control = { of: "C" | "Q"; at: Point };

export function contoursOf(d: string): Contour[] {
  const contours: Contour[] = [];
  let contour: Contour | null = null;
  let [x, y] = [0, 0];
  let start: Point = [0, 0];
  let control: Control | null = null;

  const add = (segment: Contour["segments"][number]) => {
    if (!contour) contours.push((contour = { start: [x, y], segments: [] }));
    contour.segments.push(segment);
    [x, y] = segment[segment.length - 1]!;
  };
  const quadratic = (c: Point, end: Point) =>
    add([
      [x + (2 / 3) * (c[0] - x), y + (2 / 3) * (c[1] - y)],
      [end[0] + (2 / 3) * (c[0] - end[0]), end[1] + (2 / 3) * (c[1] - end[1])],
      end,
    ]);
  const reflected = (of: "C" | "Q"): Point =>
    control?.of === of ? [2 * x - control.at[0], 2 * y - control.at[1]] : [x, y];

  for (const { command, values } of tokens(d)) {
    const kind = command.toUpperCase();
    if (kind === "Z") {
      contour = null;
      control = null;
      [x, y] = start;
      continue;
    }
    const count = ARGUMENTS[kind]!;
    for (let i = 0; i < values.length; i += count) {
      const v = values.slice(i, i + count);
      const [ox, oy] = command === kind ? [0, 0] : [x, y];
      const point = (k: number): Point => [v[k]! + ox, v[k + 1]! + oy];
      let next: Control | null = null;
      if (kind === "M" && i === 0) {
        contour = null;
        [x, y] = start = point(0);
      } else if (kind === "M" || kind === "L") add([point(0)]);
      else if (kind === "H") add([[v[0]! + ox, y]]);
      else if (kind === "V") add([[x, v[0]! + oy]]);
      else if (kind === "C" || kind === "S") {
        const first = kind === "C" ? point(0) : reflected("C");
        const k = kind === "C" ? 2 : 0;
        next = { of: "C", at: point(k) };
        add([first, point(k), point(k + 2)]);
      } else if (kind === "Q" || kind === "T") {
        const at = kind === "Q" ? point(0) : reflected("Q");
        next = { of: "Q", at };
        quadratic(at, point(kind === "Q" ? 2 : 0));
      } else for (const curve of arc([x, y], v, point(5))) add(curve);
      control = next;
    }
  }
  return contours;
}

// SVG's endpoint arc as curves of at most a quarter turn (SVG 2, appendix B.2.4).
function arc(from: Point, v: readonly number[], to: Point): Contour["segments"] {
  let [rx, ry] = [Math.abs(v[0]!), Math.abs(v[1]!)];
  if (from[0] === to[0] && from[1] === to[1]) return [];
  if (rx === 0 || ry === 0) return [[to]];
  const tilt = (v[2]! * Math.PI) / 180;
  const [cos, sin] = [Math.cos(tilt), Math.sin(tilt)];
  const [hx, hy] = [(from[0] - to[0]) / 2, (from[1] - to[1]) / 2];
  const [px, py] = [cos * hx + sin * hy, cos * hy - sin * hx];
  const grow = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2));
  rx *= grow;
  ry *= grow;
  const spread = (rx * py) ** 2 + (ry * px) ** 2;
  const side =
    (v[3] === v[4] ? -1 : 1) * Math.sqrt(Math.max(0, ((rx * ry) ** 2 - spread) / spread));
  const [cx, cy] = [(side * rx * py) / ry, (-side * ry * px) / rx];
  const first = Math.atan2((py - cy) / ry, (px - cx) / rx);
  let sweep = Math.atan2((-py - cy) / ry, (-px - cx) / rx) - first;
  if (v[4] && sweep < 0) sweep += 2 * Math.PI;
  if (!v[4] && sweep > 0) sweep -= 2 * Math.PI;

  const at = (ex: number, ey: number): Point => [
    cos * (cx + rx * ex) - sin * (cy + ry * ey) + (from[0] + to[0]) / 2,
    sin * (cx + rx * ex) + cos * (cy + ry * ey) + (from[1] + to[1]) / 2,
  ];
  const parts = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-6));
  const step = sweep / parts;
  const pull = (4 / 3) * Math.tan(step / 4);
  return Array.from({ length: parts }, (_, i) => {
    const [a, b] = [first + i * step, first + (i + 1) * step];
    return [
      at(Math.cos(a) - pull * Math.sin(a), Math.sin(a) + pull * Math.cos(a)),
      at(Math.cos(b) + pull * Math.sin(b), Math.sin(b) - pull * Math.cos(b)),
      i === parts - 1 ? to : at(Math.cos(b), Math.sin(b)),
    ] as const;
  });
}

// Below this turn the two sides simply bend; above it the outer side is rounded.
const BEND = Math.PI / 12;

// The area a round pen covers along the points. Every part of the outline turns the same way, so
// where a stroke crosses itself a font's nonzero fill still leaves no hole.
export function strokeOutline(points: readonly Point[], width: number): Contour {
  const radius = width / 2;
  const line = points.filter(
    (p, i) => i === 0 || Math.hypot(p[0] - points[i - 1]![0], p[1] - points[i - 1]![1]) > 1e-6,
  );
  const outline: Point[] = [];
  const offset = (p: Point, angle: number) =>
    outline.push([p[0] + radius * Math.sin(angle), p[1] - radius * Math.cos(angle)]);
  const round = (p: Point, from: number, turn: number) => {
    const steps = Math.max(1, Math.ceil(turn / BEND));
    for (let i = 0; i <= steps; i++) offset(p, from + (turn * i) / steps);
  };
  if (line.length === 1) round(line[0]!, 0, 2 * Math.PI);
  else {
    for (const side of [line, [...line].reverse()]) {
      const headings = side
        .slice(1)
        .map((p, i) => Math.atan2(p[1] - side[i]![1], p[0] - side[i]![0]));
      offset(side[0]!, headings[0]!);
      for (let i = 1; i < headings.length; i++) {
        const [from, p] = [headings[i - 1]!, side[i]!];
        const turned = headings[i]! - from;
        const turn = Math.atan2(Math.sin(turned), Math.cos(turned));
        if (Math.abs(turn) <= BEND) offset(p, from + turn / 2);
        else if (turn > 0) round(p, from, turn);
        else {
          offset(p, from);
          outline.push(p);
          offset(p, from + turn);
        }
      }
      round(side[side.length - 1]!, headings[headings.length - 1]!, Math.PI);
    }
  }
  return { start: outline[0]!, segments: outline.slice(1).map((p) => [p] as const) };
}

// Several outlines as one contour, with a line out to each and back over itself. Core Text reverses
// a contour it takes for another's hole, which cuts one crossing stroke out of the other.
export function joined([first, ...others]: readonly Contour[]): Contour[] {
  if (!first) return [];
  const { start } = first;
  return [
    {
      start,
      segments: [
        ...first.segments,
        [start],
        ...others.flatMap((other) => [
          [other.start] as const,
          ...other.segments,
          [other.start] as const,
          [start] as const,
        ]),
      ],
    },
  ];
}

export function mapContour({ start, segments }: Contour, move: (p: Point) => Point): Contour {
  return {
    start: move(start),
    segments: segments.map((s) =>
      s.length === 1 ? [move(s[0])] : [move(s[0]), move(s[1]), move(s[2])],
    ),
  };
}
