import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte } from "drizzle-orm";
import { alerts, recommendations, type StressLevel } from "../../drizzle/schema";
import { invokeLLM } from "../_core/llm";
import { getDb } from "../db";
import { getFieldSummary } from "./repository";
import { baselineIrrigationAdvice, needsIrrigationReminder } from "./stressEngine";
import { getStoredWeather, refreshFieldWeather, type FieldWeather } from "./weather";

type Recommendation = {
  reasoning: string;
  suggestedWaterVolume: string;
  optimalTimingWindow: string;
  irrigationMethod: string;
  confidence: number;
};

const recommendationSchema = {
  type: "object",
  properties: {
    reasoning: { type: "string", minLength: 20, maxLength: 700 },
    suggestedWaterVolume: { type: "string", minLength: 2, maxLength: 160 },
    optimalTimingWindow: { type: "string", minLength: 2, maxLength: 160 },
    irrigationMethod: { type: "string", minLength: 2, maxLength: 80 },
    confidence: { type: "integer", minimum: 0, maximum: 100 },
  },
  required: ["reasoning", "suggestedWaterVolume", "optimalTimingWindow", "irrigationMethod", "confidence"],
  additionalProperties: false,
};

/** Max lengths match the database columns, so a long AI answer can't crash the insert. */
const LIMITS = { reasoning: 700, suggestedWaterVolume: 160, optimalTimingWindow: 160, irrigationMethod: 80 } as const;
/** A recommendation built on a reading older than this would be misleading. */
export const READING_MAX_AGE_MS = 48 * 60 * 60 * 1_000;

const clip = (value: string, max: number) => {
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
};

export function parseRecommendation(content: unknown): Recommendation {
  if (typeof content !== "string") throw new Error("The AI returned an unsupported response format.");
  let parsed: Partial<Recommendation>;
  try {
    parsed = JSON.parse(content) as Partial<Recommendation>;
  } catch {
    throw new Error("The AI returned a response that was not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("The AI returned an unsupported response format.");
  if (
    typeof parsed.reasoning !== "string" ||
    typeof parsed.suggestedWaterVolume !== "string" ||
    typeof parsed.optimalTimingWindow !== "string" ||
    typeof parsed.irrigationMethod !== "string" ||
    typeof parsed.confidence !== "number" ||
    !Number.isFinite(parsed.confidence) ||
    !parsed.reasoning.trim() ||
    !parsed.suggestedWaterVolume.trim() ||
    !parsed.optimalTimingWindow.trim()
  ) {
    throw new Error("The AI recommendation did not include every required decision component.");
  }
  return {
    reasoning: clip(parsed.reasoning, LIMITS.reasoning),
    suggestedWaterVolume: clip(parsed.suggestedWaterVolume, LIMITS.suggestedWaterVolume),
    optimalTimingWindow: clip(parsed.optimalTimingWindow, LIMITS.optimalTimingWindow),
    irrigationMethod: clip(parsed.irrigationMethod, LIMITS.irrigationMethod),
    confidence: Math.max(0, Math.min(100, Math.round(parsed.confidence))),
  };
}

export function shouldCreateIrrigationAlert(riskLevel: StressLevel, optimalTimingWindow: string) {
  return needsIrrigationReminder(riskLevel, optimalTimingWindow);
}

export async function createAiRecommendation(userId: number, fieldId: number) {
  const summary = await getFieldSummary(userId, fieldId);
  if (!summary) return undefined;
  if (!summary.latestReading || !summary.latestStress) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Record a current soil, temperature, and humidity reading before requesting a recommendation.",
    });
  }
  if (Date.now() - summary.latestReading.recordedAt.getTime() > READING_MAX_AGE_MS) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The latest field reading is more than 48 hours old. Record a new reading before requesting a recommendation.",
    });
  }

  // Weather is helpful but not essential: if the weather service is down or
  // rate-limited, use the last stored forecast instead of failing outright.
  let weather: FieldWeather | null = null;
  try {
    weather = await refreshFieldWeather(summary.field);
  } catch (error) {
    console.warn("[Recommendation] weather refresh failed; using stored weather", error);
    weather = await getStoredWeather(fieldId);
  }
  const irrigation = summary.latestIrrigation;
  const prompt = {
    field: {
      name: summary.field.name,
      cropType: summary.field.cropType,
      cropStage: summary.field.cropStage,
      areaHectares: summary.field.areaHectares,
      soilType: summary.field.soilType,
      irrigationMethod: summary.field.irrigationMethod,
    },
    currentSensorData: summary.latestReading,
    stress: {
      score: summary.latestStress.score,
      level: summary.latestStress.riskLevel,
      confidence: summary.latestStress.confidence,
    },
    latestIrrigation: irrigation
      ? { occurredAt: irrigation.occurredAt.toISOString(), durationMinutes: irrigation.durationMinutes, waterVolumeLiters: irrigation.waterVolumeLiters }
      : "No completed irrigation has been recorded.",
    weather: weather
      ? { current: weather.current, nextTwoDays: weather.forecast.slice(0, 2), forecastRainfallMm: weather.forecastRainfallMm }
      : "Weather data is currently unavailable.",
  };

  // No AI configured (e.g. running locally) or the AI call fails: fall back to
  // the built-in rule engine and SAY so (source = "rule"), instead of an error.
  let recommendation: Recommendation;
  let source: "llm" | "rule" = "llm";
  try {
    recommendation = await askLlm(prompt);
  } catch (error) {
    console.warn("[Recommendation] AI unavailable; using rule-based advice", error instanceof Error ? error.message : error);
    source = "rule";
    const advice = baselineIrrigationAdvice({
      result: {
        score: summary.latestStress.score,
        level: summary.latestStress.riskLevel,
        confidence: summary.latestStress.confidence,
        factors: { soilMoisture: 0, temperature: 0, weather: 0, cropStage: 0, irrigationHistory: 0 },
      },
      areaHectares: summary.field.areaHectares,
      forecastRainfallMm: weather?.forecastRainfallMm ?? 0,
      irrigationMethod: summary.field.irrigationMethod,
      appliedSinceReadingMm: appliedSinceReadingMm(irrigation, summary.latestStress.recordedAt, summary.field.areaHectares),
    });
    recommendation = { ...advice, reasoning: `AI assistant unavailable — rule-based advice. ${advice.reasoning}`.slice(0, LIMITS.reasoning) };
  }
  const db = await getDb();
  if (!db) throw new Error("The AgriNova data store is not available.");
  const [created] = await db
    .insert(recommendations)
    .values({ fieldId, stressScoreId: summary.latestStress.id, ...recommendation, source })
    .$returningId();
  if (shouldCreateIrrigationAlert(summary.latestStress.riskLevel, recommendation.optimalTimingWindow)) {
    const reminderCutoff = new Date(Date.now() - 12 * 60 * 60 * 1_000);
    const [existingReminder] = await db
      .select({ id: alerts.id })
      .from(alerts)
      .where(
        and(
          eq(alerts.fieldId, fieldId),
          eq(alerts.type, "irrigation"),
          gte(alerts.createdAt, reminderCutoff),
        ),
      )
      .limit(1);
    if (!existingReminder) {
      await db.insert(alerts).values({
        fieldId,
        type: "irrigation",
        severity: summary.latestStress.riskLevel,
        message: `${source === "llm" ? "AI irrigation" : "Irrigation"} reminder for ${summary.field.name}: ${recommendation.optimalTimingWindow}. Suggested application: ${recommendation.suggestedWaterVolume}.`,
      });
    }
  }
  const [saved] = await db.select().from(recommendations).where(eq(recommendations.id, created.id)).limit(1);
  return saved ?? { ...recommendation, source };
}

/** Depth (mm) of the latest irrigation if it happened after the stress reading. 1 mm over 1 ha = 10,000 L. */
export function appliedSinceReadingMm(
  irrigation: { occurredAt: Date; waterVolumeLiters: number } | null,
  readingAt: Date,
  areaHectares: number,
) {
  if (!irrigation || irrigation.occurredAt.getTime() <= readingAt.getTime() || areaHectares <= 0) return 0;
  return irrigation.waterVolumeLiters / (areaHectares * 10_000);
}

async function askLlm(prompt: unknown): Promise<Recommendation> {
  const response = await invokeLLM({
    max_tokens: 450,
    response_format: { type: "json_schema", json_schema: { name: "irrigation_recommendation", strict: true, schema: recommendationSchema } },
    messages: [
      {
        role: "system",
        content:
          "You are AgriNova's irrigation decision-support assistant. Give cautious, plain-language advice. You are not an autonomous controller and must not claim certainty beyond the supplied field data. Use weather outlook to avoid unnecessary irrigation before meaningful rain. Return only the required JSON object.",
      },
      { role: "user", content: `Generate a field-specific irrigation recommendation from this input: ${JSON.stringify(prompt)}` },
    ],
  });
  return parseRecommendation(response.choices[0]?.message.content);
}

export async function getLatestRecommendation(userId: number, fieldId: number) {
  const summary = await getFieldSummary(userId, fieldId);
  if (!summary) return undefined;
  const db = await getDb();
  if (!db) throw new Error("The AgriNova data store is not available.");
  const [recommendation] = await db
    .select()
    .from(recommendations)
    .where(eq(recommendations.fieldId, fieldId))
    .orderBy(desc(recommendations.createdAt))
    .limit(1);
  return recommendation ?? null;
}

export { recommendationSchema };
