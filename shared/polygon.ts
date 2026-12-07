/**
 * Polygon helpers shared by the server (validation) and the browser (early warning).
 *
 * A field boundary whose edges cross each other (a "figure 8" or bow-tie) has
 * no sensible area or inside, so satellite clipping and area maths give
 * garbage. We reject it.
 */
export type Point = readonly [number, number];

/** Which side of line a->b is point c on? >0 left, <0 right, 0 on the line. */
function orientation(a: Point, b: Point, c: Point) {
  const value = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
  if (Math.abs(value) < 1e-18) return 0;
  return value > 0 ? 1 : 2;
}

/** Is point q on segment p-r, given the three are on one line? */
function onSegment(p: Point, q: Point, r: Point) {
  return (
    q[0] <= Math.max(p[0], r[0]) &&
    q[0] >= Math.min(p[0], r[0]) &&
    q[1] <= Math.max(p[1], r[1]) &&
    q[1] >= Math.min(p[1], r[1])
  );
}

/** Classic textbook test: do segments p1-q1 and p2-q2 touch or cross? */
export function segmentsIntersect(p1: Point, q1: Point, p2: Point, q2: Point) {
  const o1 = orientation(p1, q1, p2);
  const o2 = orientation(p1, q1, q2);
  const o3 = orientation(p2, q2, p1);
  const o4 = orientation(p2, q2, q1);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}

/**
 * True if any two non-neighbouring edges of the ring touch or cross.
 * Accepts a closed ring (first point repeated at the end) or an open one.
 */
export function ringSelfIntersects(ring: readonly Point[]) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  const closed = ring.length > 1 && first && last && first[0] === last[0] && first[1] === last[1];
  const points = closed ? ring.slice(0, -1) : ring;
  const count = points.length;
  if (count < 4) return false; // a triangle can't cross itself

  for (let i = 0; i < count; i += 1) {
    const a1 = points[i]!;
    const a2 = points[(i + 1) % count]!;
    for (let j = i + 1; j < count; j += 1) {
      // Skip the edge itself and the two edges that share a corner with it.
      if (j === i || (j + 1) % count === i || (i + 1) % count === j) continue;
      const b1 = points[j]!;
      const b2 = points[(j + 1) % count]!;
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}
