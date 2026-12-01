/**
 * Day 7 - CI Pipeline Unit, Edge-Case & Integration Test Suite
 * Context: Fitness Coaching App (Workout Plans and Progress Analytics)
 *
 * Uses Node.js built-in test runner (`node --test`) so CI fails immediately
 * with a non-zero exit code on any assertion failure.
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const createApp = require("../app");
const { resetFitnessData } = require("../routes/fitnessRoutes");
const {
  calculatePlannedAnalytics,
  calculateSessionAnalytics,
  summarizeClientAnalytics,
} = require("../utils/fitnessAnalytics");

describe("Fitness Coaching App - CI Pipeline Verification", () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp({ silentLogger: true });
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    resetFitnessData();
  });

  it("computes planned training sets and estimated duration accurately", () => {
    const analytics = calculatePlannedAnalytics([
      { sets: 4, targetReps: 8, restSeconds: 120 },
      { sets: 3, targetReps: 10, restSeconds: 90 },
    ]);

    assert.equal(analytics.totalPlannedSets, 7);
    // 10 + 4*(152/60) + 3*(130/60) = 10 + 10.133 + 6.5 = 26.633 -> 27
    assert.equal(analytics.estimatedDurationMinutes, 27);
  });

  it("computes progressive overload volume load and training strain index", () => {
    const result = calculateSessionAnalytics({
      durationMinutes: 60,
      perceivedRpe: 8.5,
      caloriesBurned: 480,
      completedExercises: [
        { name: "Back Squat", setsCompleted: 4, repsCompleted: 8, weightKg: 100 },
        { name: "Bench Press", setsCompleted: 3, repsCompleted: 10, weightKg: 80 },
      ],
    });

    assert.equal(result.totalVolumeLoadKg, 5600);
    assert.equal(result.trainingStrainIndex, 51);
    assert.equal(result.estimatedEnergyExpenditureKcal, 480);
  });

  it("EDGE CASE 1: handles bodyweight-only workouts (0 kg) and explicit 0 kcal without NaN or fallback overwrite", async () => {
    const res = await fetch(`${baseUrl}/api/v1/fitness/progress-logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: "client_calisthenics_01",
        planId: "plan_mobility_core",
        sessionDate: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
        durationMinutes: 25,
        perceivedRpe: 6.0,
        caloriesBurned: 0,
        completedExercises: [
          { name: "Push-Ups", setsCompleted: 3, repsCompleted: 15, weightKg: 0 },
          { name: "Pull-Ups", setsCompleted: 3, repsCompleted: 8, weightKg: 0 },
        ],
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 201);
    assert.equal(body.data.computedAnalytics.totalVolumeLoadKg, 0);
    assert.equal(body.data.computedAnalytics.trainingStrainIndex, 15);
    assert.equal(body.data.computedAnalytics.estimatedEnergyExpenditureKcal, 0);
  });

  it("EDGE CASE 2: guards against division-by-zero (NaN) for new clients with 0 logged sessions", async () => {
    const summary = summarizeClientAnalytics([]);
    assert.deepEqual(summary, {
      totalSessionsCompleted: 0,
      totalVolumeLoadKg: 0,
      averagePerceivedRpe: 0,
    });

    const res = await fetch(`${baseUrl}/api/v1/fitness/analytics/client_brand_new_99`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.data.summary.totalSessionsCompleted, 0);
    assert.equal(body.data.summary.averagePerceivedRpe, 0);
    assert.equal(Number.isNaN(body.data.summary.averagePerceivedRpe), false);
  });

  it("EDGE CASE 3: enforces 5-minute clock-skew boundary on sessionDate (+4m allowed, +6m blocked)", async () => {
    const fourMinutesAhead = new Date(Date.now() + 4 * 60 * 1000).toISOString();
    const sixMinutesAhead = new Date(Date.now() + 6 * 60 * 1000).toISOString();

    const basePayload = {
      clientId: "client_clock_skew",
      planId: "plan_hypertrophy_1",
      durationMinutes: 45,
      perceivedRpe: 7.5,
      completedExercises: [
        { name: "Deadlift", setsCompleted: 3, repsCompleted: 5, weightKg: 120 },
      ],
    };

    const allowedRes = await fetch(`${baseUrl}/api/v1/fitness/progress-logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...basePayload, sessionDate: fourMinutesAhead }),
    });
    assert.equal(allowedRes.status, 201);

    const blockedRes = await fetch(`${baseUrl}/api/v1/fitness/progress-logs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...basePayload, sessionDate: sixMinutesAhead }),
    });
    const blockedBody = await blockedRes.json();
    assert.equal(blockedRes.status, 422);
    assert.equal(blockedBody.error.code, "VALIDATION_ERROR");
    assert.ok(
      blockedBody.error.details.some(
        (d) => d.field === "sessionDate" && d.message.includes("cannot be in the future")
      )
    );
  });

  it("EDGE CASE 4: blocks near-maximal exertion plans (RPE >= 9.5) with zero rest interval", async () => {
    const res = await fetch(`${baseUrl}/api/v1/fitness/workout-plans`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: "client_power_01",
        coachId: "coach_sarah_01",
        planName: "Unsafe Peak Single",
        targetGoal: "strength_power",
        difficulty: "advanced",
        scheduleDaysPerWeek: 3,
        exercises: [
          {
            name: "Barbell Squat",
            sets: 3,
            targetReps: 1,
            targetRpe: 9.5,
            restSeconds: 0,
            targetWeightKg: 180,
          },
        ],
      }),
    });

    const body = await res.json();
    assert.equal(res.status, 422);
    assert.equal(body.error.code, "VALIDATION_ERROR");
  });
});
