import { cutEdge, MARK_SHAPE } from "@lydie/ui";

// The mark as a solid: a unit ball with the mark's own curved band pushed straight through it,
// upright and facing +z. From the front (and the back) its outline is exactly the mark; turned,
// the cut is a bent slot.

type Vec = [number, number, number];

export type MarkBallMesh = { positions: Float32Array; normals: Float32Array; indices: Uint32Array };

// From the band's frame (the mark's tilt undone, y down) to the mark upright with y up.
function place(p: Vec): Vec {
  const tilt = (MARK_SHAPE.tilt * Math.PI) / 180;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  return [p[0] * ct + p[1] * st, p[0] * st - p[1] * ct, p[2]];
}

const unit = (v: Vec): Vec => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

// The "band" ball as a distance field: negative inside the solid. The corners where the band's
// walls meet the ball are rounded by the mark's own fillet, tips included. In the band's frame.
function bandField(x: number, y: number, z: number): number {
  const band = MARK_SHAPE.bands[0]!;
  const k = MARK_SHAPE.fillet / 50;
  const u = 50 + 50 * x;
  const upper = (cutEdge(band, MARK_SHAPE.taper, -1)(u) - 50) / 50;
  const lower = (cutEdge(band, MARK_SHAPE.taper, 1)(u) - 50) / 50;
  // The edges are shallow curves, so the height above or below one, straightened by its slope,
  // is close to the distance to it.
  const slope = (-2 * band.sag * x) / 50;
  const inBand = Math.min(y - upper, lower - y) / Math.hypot(1, slope);
  const inBall = Math.hypot(x, y, z) - 1;
  return (
    Math.min(-k, Math.max(inBall, inBand)) +
    Math.hypot(Math.max(k + inBall, 0), Math.max(k + inBand, 0))
  );
}

// A mesh of the field's surface (surface nets): one vertex in every grid cell the surface
// crosses, pulled onto the surface, and a quad across every grid edge that crosses it.
export function markBallMesh(cells = 60): MarkBallMesh {
  const size = 2.2 / cells;
  const at = (i: number) => -1.1 + i * size;
  const n = cells + 1;
  const values = new Float32Array(n * n * n);
  for (let k = 0; k < n; k++) {
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) values[i + n * (j + n * k)] = bandField(at(i), at(j), at(k));
    }
  }
  const value = (i: number, j: number, k: number) => values[i + n * (j + n * k)]!;
  const gradient = (p: Vec): Vec => {
    const h = 1e-4;
    return unit([
      bandField(p[0] + h, p[1], p[2]) - bandField(p[0] - h, p[1], p[2]),
      bandField(p[0], p[1] + h, p[2]) - bandField(p[0], p[1] - h, p[2]),
      bandField(p[0], p[1], p[2] + h) - bandField(p[0], p[1], p[2] - h),
    ]);
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const vertexOf = new Int32Array(cells * cells * cells).fill(-1);
  const cell = (i: number, j: number, k: number) => i + cells * (j + cells * k);

  for (let k = 0; k < cells; k++) {
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          if (value(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2)) < 0) inside++;
        }
        if (inside === 0 || inside === 8) continue;
        // Pulled onto the surface, but kept in its cell so no quad folds over.
        const low: Vec = [at(i), at(j), at(k)];
        let p: Vec = [low[0] + size / 2, low[1] + size / 2, low[2] + size / 2];
        for (let step = 0; step < 4; step++) {
          const g = gradient(p);
          const d = bandField(p[0], p[1], p[2]);
          p = p.map((v, axis) =>
            Math.min(low[axis]! + size, Math.max(low[axis]!, v - g[axis]! * d)),
          ) as Vec;
        }
        vertexOf[cell(i, j, k)] = positions.length / 3;
        positions.push(...place(p));
        normals.push(...place(gradient(p)));
      }
    }
  }

  // The four cells around a grid edge, for each of the three directions an edge can run.
  const around: [Vec, Vec][] = [
    [
      [0, 1, 0],
      [0, 0, 1],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
    ],
    [
      [1, 0, 0],
      [0, 1, 0],
    ],
  ];
  for (let k = 1; k < cells; k++) {
    for (let j = 1; j < cells; j++) {
      for (let i = 1; i < cells; i++) {
        const here = value(i, j, k) < 0;
        for (let axis = 0; axis < 3; axis++) {
          const there = value(i + +(axis === 0), j + +(axis === 1), k + +(axis === 2)) < 0;
          if (here === there) continue;
          const [a, b] = around[axis]!;
          const quad = [
            vertexOf[cell(i, j, k)]!,
            vertexOf[cell(i - a[0], j - a[1], k - a[2])]!,
            vertexOf[cell(i - a[0] - b[0], j - a[1] - b[1], k - a[2] - b[2])]!,
            vertexOf[cell(i - b[0], j - b[1], k - b[2])]!,
          ] as const;
          if (quad.some((vertex) => vertex < 0)) continue;
          indices.push(quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]);
        }
      }
    }
  }
  const mesh = {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
  faceOutwards(mesh);
  return mesh;
}

// Makes every triangle wind the way its normals point, whichever way the lathe was walked.
function faceOutwards({ positions: p, normals: nm, indices }: MarkBallMesh) {
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3;
    const b = indices[t + 1]! * 3;
    const c = indices[t + 2]! * 3;
    const e1: Vec = [p[b]! - p[a]!, p[b + 1]! - p[a + 1]!, p[b + 2]! - p[a + 2]!];
    const e2: Vec = [p[c]! - p[a]!, p[c + 1]! - p[a + 1]!, p[c + 2]! - p[a + 2]!];
    const face: Vec = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    const along =
      face[0] * (nm[a]! + nm[b]! + nm[c]!) +
      face[1] * (nm[a + 1]! + nm[b + 1]! + nm[c + 1]!) +
      face[2] * (nm[a + 2]! + nm[b + 2]! + nm[c + 2]!);
    if (along < 0) {
      indices[t + 1] = c / 3;
      indices[t + 2] = b / 3;
    }
  }
}
