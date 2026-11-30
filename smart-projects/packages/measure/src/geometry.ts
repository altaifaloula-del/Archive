// Room geometry in millimetres: polygons with optional arcs (bulge per edge), area, perimeter,
// self-intersection check, and a wall-to-wall carpet roll estimate.
//
// A vertex may carry `bulge` for the edge that starts at it (DXF convention): bulge = tan(θ/4) where θ is the arc's
// included angle; bulge > 0 means the arc runs counter-clockwise from this vertex to the next (it bulges to the right
// of the edge direction). bulge = 1 is a semicircle; 0 or absent is a straight wall.

export interface Vertex { x: number; y: number; bulge?: number }
export interface Shape { area: number; perimeter: number; bbox: { minX: number; minY: number; maxX: number; maxY: number } }

export class GeometryError extends Error {
  constructor(public readonly code: 'too_few_points' | 'self_intersecting' | 'zero_area' | 'invalid_point' | 'invalid_bulge') { super(code); }
}

export const rectangle = (lengthMm: number, widthMm: number): Vertex[] =>
  [{ x: 0, y: 0 }, { x: lengthMm, y: 0 }, { x: lengthMm, y: widthMm }, { x: 0, y: widthMm }];

/** Arc data for an edge p→q with bulge b: chord c, radius r, included angle θ. */
function arc(p: Vertex, q: Vertex, b: number) {
  const c = Math.hypot(q.x - p.x, q.y - p.y);
  const theta = 4 * Math.atan(Math.abs(b));
  const r = c / (2 * Math.sin(theta / 2));
  const segment = (r * r / 2) * (theta - Math.sin(theta)); // area between chord and arc
  return { c, theta, r, length: r * theta, segment };
}

function segmentsIntersect(a: Vertex, b: Vertex, c: Vertex, d: Vertex): boolean {
  const o = (p: Vertex, q: Vertex, r: Vertex) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  if (o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0) return true;
  const on = (p: Vertex, q: Vertex, r: Vertex) => Math.min(p.x, q.x) <= r.x && r.x <= Math.max(p.x, q.x) && Math.min(p.y, q.y) <= r.y && r.y <= Math.max(p.y, q.y);
  return (o1 === 0 && on(a, b, c)) || (o2 === 0 && on(a, b, d)) || (o3 === 0 && on(c, d, a)) || (o4 === 0 && on(c, d, b));
}

/** Area (mm²) and perimeter (mm) of a closed room outline. Chords are checked for self-intersection. */
export function measureShape(points: Vertex[]): Shape {
  if (points.length < 2) throw new GeometryError('too_few_points');
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new GeometryError('invalid_point');
    if (p.bulge !== undefined && (!Number.isFinite(p.bulge) || Math.abs(p.bulge) > 1e6)) throw new GeometryError('invalid_bulge');
  }
  const hasArcs = points.some((p) => p.bulge);
  if (points.length < 3 && !hasArcs) throw new GeometryError('too_few_points');

  const n = points.length;
  if (n >= 4) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // neighbours share a vertex
      if (segmentsIntersect(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n])) throw new GeometryError('self_intersecting');
    }
  }

  let signed = 0, perimeter = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = points[i], q = points[(i + 1) % n];
    signed += (p.x * q.y - q.x * p.y) / 2;
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    if (p.bulge) {
      const a = arc(p, q, p.bulge);
      signed += Math.sign(p.bulge) * a.segment;
      perimeter += a.length;
      // Extend the bounding box with points sampled along the arc (an arc can reach beyond its chord's ends).
      const s = Math.sign(p.bulge);
      const nx = (q.y - p.y) / a.c, ny = -(q.x - p.x) / a.c;     // right-hand normal of p→q (the bulge side for b > 0)
      const dc = (a.c / 2) / Math.tan(a.theta / 2);              // midpoint → centre (negative when θ > π)
      const cx = (p.x + q.x) / 2 - s * nx * dc, cy = (p.y + q.y) / 2 - s * ny * dc;
      const a0 = Math.atan2(p.y - cy, p.x - cx);
      for (let k = 1; k < 64; k++) {
        const t = a0 + s * a.theta * (k / 64);
        const ax = cx + a.r * Math.cos(t), ay = cy + a.r * Math.sin(t);
        minX = Math.min(minX, ax); maxX = Math.max(maxX, ax); minY = Math.min(minY, ay); maxY = Math.max(maxY, ay);
      }
    } else {
      perimeter += Math.hypot(q.x - p.x, q.y - p.y);
    }
  }
  const area = Math.abs(signed);
  if (area < 1) throw new GeometryError('zero_area');
  return { area, perimeter, bbox: { minX, minY, maxX, maxY } };
}

/** Interior angle at each vertex in degrees (straight edges), useful to check a surveyed outline closes properly. */
export function interiorAngles(points: Vertex[]): number[] {
  const n = points.length;
  let signed = 0;
  for (let i = 0; i < n; i++) { const p = points[i], q = points[(i + 1) % n]; signed += p.x * q.y - q.x * p.y; }
  const ccw = signed > 0;
  return points.map((_, i) => {
    const prev = points[(i - 1 + n) % n], cur = points[i], next = points[(i + 1) % n];
    const a1 = Math.atan2(prev.y - cur.y, prev.x - cur.x), a2 = Math.atan2(next.y - cur.y, next.x - cur.x);
    let deg = ((ccw ? a1 - a2 : a2 - a1) * 180) / Math.PI;
    deg = ((deg % 360) + 360) % 360;
    return Math.round(deg * 100) / 100;
  });
}

export interface CarpetEstimate {
  areaMm2: number; rollWidthMm: number; direction: 'x' | 'y'; strips: number; stripLengthMm: number;
  totalLengthMm: number; purchasedAreaMm2: number; wastePct: number;
}

/**
 * Wall-to-wall carpet from a roll: strips laid along the room's longer usable direction, each strip the bounding
 * length plus trim. Bounding-box based, so it over-estimates L-shaped rooms (safe for ordering). Picks the cheaper direction.
 */
export function carpetEstimate(points: Vertex[], rollWidthMm = 4000, trimMm = 100): CarpetEstimate {
  const shape = measureShape(points);
  const w = shape.bbox.maxX - shape.bbox.minX, h = shape.bbox.maxY - shape.bbox.minY;
  const option = (direction: 'x' | 'y') => {
    const along = direction === 'x' ? w : h, across = direction === 'x' ? h : w;
    const strips = Math.ceil(across / rollWidthMm - 1e-9);
    const stripLength = Math.ceil(along) + trimMm;
    return { direction, strips, stripLengthMm: stripLength, totalLengthMm: strips * stripLength };
  };
  const best = [option('x'), option('y')].sort((a, b) => a.totalLengthMm - b.totalLengthMm || a.strips - b.strips)[0];
  const purchased = best.totalLengthMm * rollWidthMm;
  return {
    areaMm2: shape.area, rollWidthMm, ...best, purchasedAreaMm2: purchased,
    wastePct: Math.round(((purchased - shape.area) / purchased) * 1000) / 10,
  };
}
