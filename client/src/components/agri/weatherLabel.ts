/**
 * Plain-language label for a WMO weather code (what Open-Meteo returns).
 * https://open-meteo.com/en/docs — "WMO Weather interpretation codes".
 * The old version called everything up to 67 "Rain" (so fog and drizzle showed
 * as rain) and called ordinary rain showers (80–82) a "Storm".
 */
export function weatherLabel(code: number) {
  if (code === 0) return "Clear";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Cloudy";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 51 && code <= 57) return "Drizzle";
  if (code >= 61 && code <= 67) return "Rain";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 80 && code <= 82) return "Rain showers";
  if (code === 85 || code === 86) return "Snow showers";
  if (code >= 95) return "Thunderstorm";
  return "Unknown";
}
