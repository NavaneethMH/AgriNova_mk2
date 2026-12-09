export type BoundaryPosition = [number, number];
export type FieldBoundary = {
  type: "Feature";
  properties: Record<string, unknown>;
  geometry: { type: "Polygon"; coordinates: BoundaryPosition[][] };
};

export function appendBoundaryPoint(points: BoundaryPosition[], point: BoundaryPosition) {
  return [...points, point];
}

export function toFeatureBoundary(points: BoundaryPosition[]): FieldBoundary | null {
  if (points.length < 3) return null;
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[...points, points[0]!]] } };
}

export function pointsFromBoundary(boundary: FieldBoundary | null) {
  const ring = boundary?.geometry.coordinates[0] ?? [];
  return ring.length > 1 ? ring.slice(0, -1) : [];
}

/**
 * Turn typed corners into boundary points. One corner per line, written the
 * way phones and Google Maps show them: "latitude, longitude"
 * (e.g. "12.9716, 77.5946"). Returns GeoJSON order [longitude, latitude].
 */
export function parseCornerText(text: string): { points: BoundaryPosition[] } | { error: string } {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const points: BoundaryPosition[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const parts = line.split(/[\s,;]+/).filter(Boolean);
    const latitude = Number(parts[0]);
    const longitude = Number(parts[1]);
    if (parts.length !== 2 || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return { error: `Line ${index + 1} should look like "12.9716, 77.5946" (latitude, longitude).` };
    }
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return { error: `Line ${index + 1}: latitude must be -90 to 90 and longitude -180 to 180.` };
    }
    points.push([longitude, latitude]);
  }
  // If the user repeated the first corner at the end, drop the repeat.
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length > 1 && first && last && first[0] === last[0] && first[1] === last[1]) points.pop();
  if (new Set(points.map(point => point.join(","))).size < 3) return { error: "Enter at least three different corners." };
  return { points };
}

/** The reverse, for showing a saved boundary in the text box. */
export function cornersToText(points: BoundaryPosition[]) {
  return points.map(([longitude, latitude]) => `${latitude}, ${longitude}`).join("\n");
}
