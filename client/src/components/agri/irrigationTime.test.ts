import { describe, expect, it } from "vitest";
import { irrigationTimeFor, localDateString } from "./irrigationTime";
import { cornersToText, parseCornerText } from "./fieldBoundary";

describe("irrigation time from the form date", () => {
  it("never produces a future time for today, even early in the morning", () => {
    const earlyMorning = new Date(2026, 5, 10, 4, 30);
    const result = irrigationTimeFor(localDateString(earlyMorning), earlyMorning);
    expect(result.getTime()).toBeLessThanOrEqual(earlyMorning.getTime());
  });

  it("uses 06:00 local time for an earlier day", () => {
    const result = irrigationTimeFor("2026-06-08", new Date(2026, 5, 10, 9));
    expect(result.getHours()).toBe(6);
    expect(result.getDate()).toBe(8);
  });
});

describe("typed field corners", () => {
  it("reads 'latitude, longitude' lines into GeoJSON order", () => {
    const parsed = parseCornerText("12.9716, 77.5946\n12.9716 77.5960\n12.9705;77.5960\n\n12.9716, 77.5946");
    expect(parsed).toEqual({ points: [[77.5946, 12.9716], [77.596, 12.9716], [77.596, 12.9705]] });
  });

  it("explains what is wrong with a bad line", () => {
    expect(parseCornerText("12.97, 77.59\nhello")).toEqual({ error: expect.stringContaining("Line 2") });
    expect(parseCornerText("95, 77\n1, 2\n3, 4")).toEqual({ error: expect.stringContaining("latitude must be") });
    expect(parseCornerText("1, 2\n1, 2\n1, 2")).toEqual({ error: expect.stringContaining("three different") });
  });

  it("round-trips through the text box", () => {
    const points: [number, number][] = [[77.5946, 12.9716], [77.596, 12.9716], [77.596, 12.9705]];
    expect(parseCornerText(cornersToText(points))).toEqual({ points });
  });
});

describe("weather labels", async () => {
  const { weatherLabel } = await import("./weatherLabel");
  it("names fog, drizzle and showers correctly", () => {
    expect(weatherLabel(45)).toBe("Fog");
    expect(weatherLabel(53)).toBe("Drizzle");
    expect(weatherLabel(63)).toBe("Rain");
    expect(weatherLabel(81)).toBe("Rain showers");
    expect(weatherLabel(95)).toBe("Thunderstorm");
  });
});
