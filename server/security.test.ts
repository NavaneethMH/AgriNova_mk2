import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkRateLimit, resetRateLimits } from "./_core/rateLimit";
import { requireJsonForTrpcWrites } from "./_core/httpGuards";
import { fieldBoundarySchema, MAX_RING_VERTICES } from "./agri/geojson";
import { irrigationTimeSchema } from "./routers/agri";
import { usableForecastRainfall } from "./agri/repository";
import { parseRecommendation } from "./agri/recommendations";
import { parseRemoteSatelliteResponse } from "./agri/satellite";
import { ENV } from "./_core/env";
import { sdk } from "./_core/sdk";

const square = { type: "Polygon", coordinates: [[[77.58, 12.96], [77.59, 12.96], [77.59, 12.97], [77.58, 12.97], [77.58, 12.96]]] };

describe("rate limiter", () => {
  beforeEach(() => resetRateLimits());

  it("blocks after the limit and allows again after the window", () => {
    const start = 1_000_000;
    expect(checkRateLimit("k", 2, 1_000, start).allowed).toBe(true);
    expect(checkRateLimit("k", 2, 1_000, start + 1).allowed).toBe(true);
    expect(checkRateLimit("k", 2, 1_000, start + 2).allowed).toBe(false);
    expect(checkRateLimit("other", 2, 1_000, start + 2).allowed).toBe(true);
    expect(checkRateLimit("k", 2, 1_000, start + 1_001).allowed).toBe(true);
  });
});

describe("CSRF guard", () => {
  function run(method: string, contentType?: string, fetchSite?: string) {
    const next = vi.fn();
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    const headers: Record<string, string> = {};
    if (contentType) headers["content-type"] = contentType;
    if (fetchSite) headers["sec-fetch-site"] = fetchSite;
    requireJsonForTrpcWrites({ method, headers } as never, res as never, next);
    return { next, res };
  }

  it("lets JSON writes and GET reads through", () => {
    expect(run("POST", "application/json").next).toHaveBeenCalled();
    expect(run("GET").next).toHaveBeenCalled();
  });

  it("rejects JSON writes the browser marks as cross-site or from a sibling subdomain", () => {
    expect(run("POST", "application/json", "same-origin").next).toHaveBeenCalled();
    for (const site of ["cross-site", "same-site"]) {
      const { next, res } = run("POST", "application/json", site);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
    }
  });

  it("rejects writes a cross-site HTML form could send", () => {
    for (const type of ["multipart/form-data; boundary=x", "application/x-www-form-urlencoded", "text/plain", "application/octet-stream", undefined]) {
      const { next, res } = run("POST", type);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(415);
    }
  });
});

describe("field boundary validation", () => {
  it("accepts a normal closed polygon", () => {
    expect(fieldBoundarySchema.safeParse(square).success).toBe(true);
  });

  it("rejects a closed polygon with fewer than three distinct points", () => {
    const degenerate = { type: "Polygon", coordinates: [[[1, 1], [1, 1], [1, 1], [1, 1]]] };
    expect(fieldBoundarySchema.safeParse(degenerate).success).toBe(false);
  });

  it("rejects oversized polygons", () => {
    const ring = Array.from({ length: MAX_RING_VERTICES + 5 }, (_, index) => [77 + index * 1e-6, 12]);
    ring.push(ring[0]!);
    expect(fieldBoundarySchema.safeParse({ type: "Polygon", coordinates: [ring] }).success).toBe(false);
  });
});

describe("irrigation time validation", () => {
  it("rejects future and very old irrigation dates", () => {
    expect(irrigationTimeSchema.safeParse(new Date()).success).toBe(true);
    expect(irrigationTimeSchema.safeParse(new Date(Date.now() + 24 * 3_600_000)).success).toBe(false);
    expect(irrigationTimeSchema.safeParse(new Date("2000-01-01")).success).toBe(false);
  });
});

describe("stale weather", () => {
  it("ignores a rain forecast older than 24 hours", () => {
    const now = new Date("2026-06-10T12:00:00Z");
    expect(usableForecastRainfall({ recordedAt: new Date("2026-06-10T06:00:00Z"), forecastRainfallMm: 12 }, now)).toBe(12);
    expect(usableForecastRainfall({ recordedAt: new Date("2026-06-01T06:00:00Z"), forecastRainfallMm: 12 }, now)).toBe(0);
    expect(usableForecastRainfall(undefined, now)).toBe(0);
  });
});

describe("LLM output hardening", () => {
  it("gives a clear error for non-JSON output", () => {
    expect(() => parseRecommendation("not json")).toThrow("not valid JSON");
  });

  it("clips over-long fields so they fit the database columns", () => {
    const result = parseRecommendation(
      JSON.stringify({ reasoning: "x".repeat(5_000), suggestedWaterVolume: "y".repeat(500), optimalTimingWindow: "z".repeat(500), irrigationMethod: "drip", confidence: 250 }),
    );
    expect(result.reasoning.length).toBeLessThanOrEqual(700);
    expect(result.suggestedWaterVolume.length).toBeLessThanOrEqual(160);
    expect(result.optimalTimingWindow.length).toBeLessThanOrEqual(160);
    expect(result.confidence).toBe(100);
  });
});

describe("remote satellite response validation", () => {
  const valid = {
    provider: "google-earth-engine-sentinel-2",
    indexType: "ndvi",
    overlayUrl: "https://earthengine.googleapis.com/thumb.png",
    bounds: { north: 12.97, south: 12.96, east: 77.59, west: 77.58 },
    meanValue: 0.42,
    acquiredAt: "2026-06-01T05:00:00Z",
    cloudPercent: 4,
    mode: "earth_engine",
  };

  it("accepts a well-formed response", () => {
    expect(parseRemoteSatelliteResponse(valid, "ndvi").meanValue).toBe(0.42);
  });

  it("rejects dangerous URLs, wrong index types, and bad numbers", () => {
    expect(() => parseRemoteSatelliteResponse({ ...valid, overlayUrl: "javascript:alert(1)" }, "ndvi")).toThrow();
    expect(() => parseRemoteSatelliteResponse({ ...valid, overlayUrl: "http://insecure.example/x.png" }, "ndvi")).toThrow();
    expect(() => parseRemoteSatelliteResponse(valid, "ndwi")).toThrow("wrong index type");
    expect(() => parseRemoteSatelliteResponse({ ...valid, meanValue: 7 }, "ndvi")).toThrow();
  });
});

describe("session secret", () => {
  const original = { secret: ENV.cookieSecret, appId: ENV.appId };
  afterEach(() => {
    ENV.cookieSecret = original.secret;
    ENV.appId = original.appId;
  });

  it("refuses to sign sessions with a missing or short secret", async () => {
    ENV.cookieSecret = "";
    await expect(sdk.createSessionToken("user-1", { name: "A" })).rejects.toThrow("JWT_SECRET");
    ENV.cookieSecret = "abc";
    await expect(sdk.createSessionToken("user-1", { name: "A" })).rejects.toThrow("JWT_SECRET");
  });

  it("does not accept a token forged with a guessable short secret", async () => {
    ENV.cookieSecret = "abc";
    ENV.appId = "agrinova-test";
    const { SignJWT } = await import("jose");
    const forged = await new SignJWT({ openId: "victim", appId: "agrinova-test", name: "x" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("abc"));
    expect(await sdk.verifySession(forged)).toBeNull();
  });

  it("round-trips a real token and rejects one minted for another app", async () => {
    ENV.cookieSecret = "a-sufficiently-long-test-secret";
    ENV.appId = "agrinova-test";
    const token = await sdk.createSessionToken("user-1", { name: "A" });
    expect((await sdk.verifySession(token))?.openId).toBe("user-1");
    ENV.appId = "some-other-app";
    expect(await sdk.verifySession(token)).toBeNull();
  });
});

describe("self-crossing field boundaries", () => {
  it("detects a bow-tie but accepts normal shapes", async () => {
    const { ringSelfIntersects } = await import("@shared/polygon");
    expect(ringSelfIntersects([[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]])).toBe(true);
    expect(ringSelfIntersects([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]])).toBe(false);
    // Concave "L" shape is fine.
    expect(ringSelfIntersects([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2], [0, 0]])).toBe(false);
    // An edge that doubles back onto another edge counts as touching.
    expect(ringSelfIntersects([[0, 0], [2, 0], [2, 1], [1, 0], [0, 1], [0, 0]])).toBe(true);
  });

  it("is rejected by the server's boundary schema", () => {
    const bowtie = { type: "Polygon", coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] };
    const result = fieldBoundarySchema.safeParse(bowtie);
    expect(result.success).toBe(false);
  });

  it("checks a max-size polygon quickly", async () => {
    const { ringSelfIntersects } = await import("@shared/polygon");
    const ring: [number, number][] = Array.from({ length: MAX_RING_VERTICES - 1 }, (_, index) => {
      const angle = (index / (MAX_RING_VERTICES - 1)) * Math.PI * 2;
      return [77 + Math.cos(angle) * 0.01, 12 + Math.sin(angle) * 0.01];
    });
    ring.push(ring[0]!);
    const started = Date.now();
    expect(ringSelfIntersects(ring)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_500);
  });
});

describe("readable validation errors", () => {
  it("turns zod issues into one plain sentence", async () => {
    const { z } = await import("zod");
    const { friendlyZodMessage } = await import("./_core/friendlyErrors");
    const schema = z.object({ humidityPercent: z.number().max(100), name: z.string().min(2) });
    const big = schema.safeParse({ humidityPercent: 150, name: "ok" });
    expect(friendlyZodMessage(big.error!)).toBe("Humidity percent must be at most 100.");
    const short = schema.safeParse({ humidityPercent: 5, name: "a" });
    expect(friendlyZodMessage(short.error!)).toBe("Name must be at least 2 characters.");
  });
});
