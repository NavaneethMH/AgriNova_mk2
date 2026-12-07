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
  function run(method: string, contentType?: string) {
    const next = vi.fn();
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    requireJsonForTrpcWrites({ method, headers: contentType ? { "content-type": contentType } : {} } as never, res as never, next);
    return { next, res };
  }

  it("lets JSON writes and GET reads through", () => {
    expect(run("POST", "application/json").next).toHaveBeenCalled();
    expect(run("GET").next).toHaveBeenCalled();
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
