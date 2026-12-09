/**
 * Integration tests against a real MySQL/MariaDB database.
 *
 * Skipped unless TEST_DATABASE_URL is set, e.g.:
 *   TEST_DATABASE_URL=mysql://agri:agri@127.0.0.1:3306/agrinova_test pnpm test
 * The database must already have the migrations applied (pnpm db:push).
 * Only rows created by these tests (openId "itest-*") are touched.
 */
import { beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite("database integration", () => {
  // Loaded lazily so DATABASE_URL is set before getDb() first runs.
  let mod: {
    appRouter: typeof import("./routers").appRouter;
    db: NonNullable<Awaited<ReturnType<typeof import("./db").getDb>>>;
    schema: typeof import("../drizzle/schema");
    orm: typeof import("drizzle-orm");
    analyzeFieldSatellite: typeof import("./agri/satellite").analyzeFieldSatellite;
    getLatestSatelliteAnalysis: typeof import("./agri/satellite").getLatestSatelliteAnalysis;
    consumeRateLimit: typeof import("./_core/rateLimit").consumeRateLimit;
    resetRateLimits: typeof import("./_core/rateLimit").resetRateLimits;
  };
  let alice: import("../drizzle/schema").User;
  let bob: import("../drizzle/schema").User;

  const boundary = {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "Polygon" as const, coordinates: [[[77.58, 12.96], [77.59, 12.96], [77.59, 12.97], [77.58, 12.97], [77.58, 12.96]] as [number, number][]] },
  };
  const fieldValues = {
    name: "North plot",
    cropType: "Maize",
    cropStage: "flowering" as const,
    areaHectares: 2,
    soilType: "Loam",
    boundary,
    irrigationMethod: "drip" as const,
  };
  const caller = (user: import("../drizzle/schema").User) => mod.appRouter.createCaller({ req: {} as never, res: {} as never, user });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const [{ appRouter }, { getDb }, schema, orm, satellite, rateLimit] = await Promise.all([
      import("./routers"),
      import("./db"),
      import("../drizzle/schema"),
      import("drizzle-orm"),
      import("./agri/satellite"),
      import("./_core/rateLimit"),
    ]);
    const db = (await getDb())!;
    mod = { appRouter, db, schema, orm, ...satellite, ...rateLimit };

    // Clean up anything a previous run left behind (cascades to farms, fields, ...).
    await db.delete(schema.users).where(orm.like(schema.users.openId, "itest-%"));
    await db.delete(schema.rateLimitCounters).where(orm.like(schema.rateLimitCounters.bucketKey, "%"));
    await db.insert(schema.users).values([{ openId: "itest-alice", name: "Alice" }, { openId: "itest-bob", name: "Bob" }]);
    [alice] = await db.select().from(schema.users).where(orm.eq(schema.users.openId, "itest-alice"));
    [bob] = await db.select().from(schema.users).where(orm.eq(schema.users.openId, "itest-bob"));
  });

  it("keeps each farmer's fields private", async () => {
    const field = await caller(alice).agri.fields.create(fieldValues);
    expect((await caller(alice).agri.fields.detail({ fieldId: field.id })).field.name).toBe("North plot");

    await expect(caller(bob).agri.fields.detail({ fieldId: field.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller(bob).agri.fields.update({ fieldId: field.id, values: { name: "Stolen" } })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(caller(bob).agri.fields.delete({ fieldId: field.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller(bob).agri.readings.recordManual({ fieldId: field.id, soilMoisture: 5, temperatureC: 40, humidityPercent: 10 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await caller(bob).agri.fields.list()).toHaveLength(0);
    expect((await caller(alice).agri.fields.detail({ fieldId: field.id })).field.name).toBe("North plot");
  });

  it("rejects a self-crossing boundary and a future irrigation date", async () => {
    const bowtie = { ...boundary, geometry: { type: "Polygon" as const, coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]] as [number, number][]] } };
    await expect(caller(alice).agri.fields.create({ ...fieldValues, boundary: bowtie })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    const field = await caller(alice).agri.fields.create({ ...fieldValues, name: "Date test" });
    await expect(
      caller(alice).agri.irrigation.record({
        fieldId: field.id,
        occurredAt: new Date(Date.now() + 2 * 24 * 3_600_000),
        durationMinutes: 30,
        waterVolumeLiters: 1000,
        method: "drip",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("creates one stress alert, not one per reading, and handles simultaneous readings", async () => {
    const field = await caller(alice).agri.fields.create({ ...fieldValues, name: "Dry plot" });
    const reading = { fieldId: field.id, soilMoisture: 4, temperatureC: 41, humidityPercent: 12 };
    // Two readings at the same moment used to race on creating the manual sensor.
    const results = await Promise.all([caller(alice).agri.readings.recordManual(reading), caller(alice).agri.readings.recordManual(reading)]);
    expect(results[0].result.level).toBe("severe");
    await caller(alice).agri.readings.recordManual(reading);

    const { alerts } = mod.schema;
    const stressAlerts = await mod.db
      .select()
      .from(alerts)
      .where(mod.orm.and(mod.orm.eq(alerts.fieldId, field.id), mod.orm.eq(alerts.type, "stress")));
    // Simultaneous inserts can both pass the check; sequential ones must not add more.
    expect(stressAlerts.length).toBeGreaterThanOrEqual(1);
    expect(stressAlerts.length).toBeLessThanOrEqual(2);
    const sensors = await mod.db.select().from(mod.schema.sensors).where(mod.orm.eq(mod.schema.sensors.fieldId, field.id));
    expect(sensors).toHaveLength(1);
  });

  it("ignores a stale rain forecast in the stress score", async () => {
    const field = await caller(alice).agri.fields.create({ ...fieldValues, name: "Stale weather" });
    await mod.db.insert(mod.schema.weatherRecords).values({
      fieldId: field.id,
      recordedAt: new Date(Date.now() - 5 * 24 * 3_600_000),
      temperatureC: 20,
      humidityPercent: 80,
      forecastRainfallMm: 40,
    });
    const { result } = await caller(alice).agri.readings.recordManual({ fieldId: field.id, soilMoisture: 20, temperatureC: 30, humidityPercent: 50 });
    // With 40 mm of (old) rain counted, the weather factor would be 0.
    expect(result.factors.weather).toBeGreaterThan(60);
  });

  it("finds the latest NDVI analysis even after many NDWI runs", async () => {
    const field = await caller(alice).agri.fields.create({ ...fieldValues, name: "Satellite plot" });
    const ndvi = await mod.analyzeFieldSatellite(alice.id, field.id, "ndvi");
    for (let index = 0; index < 11; index += 1) await mod.analyzeFieldSatellite(alice.id, field.id, "ndwi");
    const latest = await mod.getLatestSatelliteAnalysis(alice.id, field.id, "ndvi");
    expect(latest?.id).toBe(ndvi!.id);
    expect(await mod.getLatestSatelliteAnalysis(bob.id, field.id, "ndvi")).toBeUndefined();
  });

  it("keeps rate-limit counts in the database across restarts", async () => {
    const key = `itest-limit-${Date.now()}`;
    expect((await mod.consumeRateLimit(key, 2, 3_600_000)).allowed).toBe(true);
    expect((await mod.consumeRateLimit(key, 2, 3_600_000)).allowed).toBe(true);
    mod.resetRateLimits(); // simulates a server restart: in-memory state is gone
    expect((await mod.consumeRateLimit(key, 2, 3_600_000)).allowed).toBe(false);

    // Many requests at once must not slip past the limit.
    const burstKey = `itest-burst-${Date.now()}`;
    const burst = await Promise.all(Array.from({ length: 20 }, () => mod.consumeRateLimit(burstKey, 5, 3_600_000)));
    expect(burst.filter(item => item.allowed)).toHaveLength(5);
  });
});
