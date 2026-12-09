import { z } from "zod";
import { ringSelfIntersects } from "@shared/polygon";

export type GeoJsonPosition = [number, number];
export type GeoJsonPolygon = {
  type: "Polygon";
  coordinates: GeoJsonPosition[][];
};
export type GeoJsonFeature = {
  type: "Feature";
  properties: Record<string, unknown>;
  geometry: GeoJsonPolygon;
};
export type FieldBoundary = GeoJsonPolygon | GeoJsonFeature;

const positionSchema = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
// Limits stop a single request from sending a huge polygon that is slow to
// store, hash, render and send to the satellite service.
export const MAX_RING_VERTICES = 2_000;
export const MAX_POLYGON_RINGS = 20;
/** Total across all rings, so the self-intersection check stays fast. */
export const MAX_TOTAL_VERTICES = 5_000;
const linearRingSchema = z.array(positionSchema).min(4).max(MAX_RING_VERTICES);
const polygonSchema = z.object({ type: z.literal("Polygon"), coordinates: z.array(linearRingSchema).min(1).max(MAX_POLYGON_RINGS) });
const featureSchema = z.object({ type: z.literal("Feature"), properties: z.record(z.string(), z.unknown()).default({}), geometry: polygonSchema });

export const fieldBoundarySchema = z.union([polygonSchema, featureSchema]).superRefine((value, ctx) => {
  const outerRing = value.type === "Feature" ? value.geometry.coordinates[0] : value.coordinates[0];
  if (!outerRing) {
    ctx.addIssue({ code: "custom", message: "A field boundary needs an outer polygon ring." });
    return;
  }
  const first = outerRing[0];
  const last = outerRing[outerRing.length - 1];
  if (!first || !last || first[0] !== last[0] || first[1] !== last[1]) {
    ctx.addIssue({ code: "custom", message: "The field polygon must be closed." });
    return;
  }
  // [a, a, a, a] is "closed" but has no area. Need 3+ different corners.
  const distinct = new Set(outerRing.slice(0, -1).map(([longitude, latitude]) => `${longitude},${latitude}`));
  if (distinct.size < 3) {
    ctx.addIssue({ code: "custom", message: "The field boundary needs at least three distinct points." });
    return;
  }
  const rings = value.type === "Feature" ? value.geometry.coordinates : value.coordinates;
  if (rings.reduce((total, ring) => total + ring.length, 0) > MAX_TOTAL_VERTICES) {
    ctx.addIssue({ code: "custom", message: "The field boundary has too many points." });
    return;
  }
  if (rings.some(ring => ringSelfIntersects(ring))) {
    ctx.addIssue({ code: "custom", message: "The field boundary crosses over itself. Redraw it so the edges do not cross." });
  }
});

export function polygonFromBoundary(boundary: FieldBoundary): GeoJsonPolygon {
  return boundary.type === "Feature" ? boundary.geometry : boundary;
}

export function centroidFromBoundary(boundary: FieldBoundary) {
  const ring = polygonFromBoundary(boundary).coordinates[0] ?? [];
  const points = ring.slice(0, -1);
  if (points.length < 3) throw new Error("The field boundary needs at least three distinct points.");
  const sum = points.reduce((accumulator, [longitude, latitude]) => ({ latitude: accumulator.latitude + latitude, longitude: accumulator.longitude + longitude }), { latitude: 0, longitude: 0 });
  return { latitude: sum.latitude / points.length, longitude: sum.longitude / points.length };
}

export function parseStoredBoundary(value: string | null): FieldBoundary | null {
  if (!value) return null;
  try {
    return fieldBoundarySchema.parse(JSON.parse(value));
  } catch {
    return null;
  }
}
