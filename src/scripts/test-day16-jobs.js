/**
 * Day 16 - Queue & Background Jobs Verification Suite
 * Context: Fitness Coaching App (Workout Plans and Progress Analytics)
 *
 * Verifies:
 * 1. Async enqueue (`202 Accepted`) + UI polling (`queued` -> `completed` with ACWR & CSV)
 * 2. Enqueue & execution idempotency (`Idempotency-Key` prevents duplicate jobs & duplicate outputs)
 * 3. Transient failure -> exponential backoff retries -> automatic recovery
 * 4. Edge Case: Exhausted retries & permanent poison-pill errors -> DLQ + safe replay
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const createApp = require("../app");
const { resetFitnessData, progressLogs } = require("../routes/fitnessRoutes");
const { FitnessReportJobQueue } = require("../day16-jobs/fitnessReportQueue");

describe("Day 16 - Queue & Background Jobs (Fitness Coaching App)", () => {
  let fitnessReportQueue;
  let server;
  let baseUrl;
  const reportLines = [];

  before(async () => {
    fitnessReportQueue = new FitnessReportJobQueue({
      progressLogsProvider: () => progressLogs,
      maxAttempts: 3,
      baseBackoffMs: 15,
      maxBackoffMs: 100,
    });

    const app = createApp({ silentLogger: true, fitnessReportQueue });
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    const outPath = path.join(__dirname, "../../test-output-day16.txt");
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf-8");
  });

  beforeEach(async () => {
    resetFitnessData();
    fitnessReportQueue.reset();

    // Seed two logged sessions for client_alex_99 within week 2026-12-07..2026-12-13
    for (const day of ["2026-12-08T10:00:00.000Z", "2026-12-10T10:00:00.000Z"]) {
      const res = await fetch(`${baseUrl}/api/v1/fitness/progress-logs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: "client_alex_99",
          planId: "plan_hypertrophy_1",
          sessionDate: day,
          durationMinutes: 60,
          perceivedRpe: 8.0,
          completedExercises: [
            { name: "Back Squat", setsCompleted: 4, repsCompleted: 8, weightKg: 100 },
          ],
        }),
      });
      assert.equal(res.status, 201);
    }
  });

  it("ASYNC ENQUEUE & UI POLLING: accepts weekly report job (202), exposes queued status, and delivers ACWR + CSV upon completion", async () => {
    const enqueueRes = await fetch(`${baseUrl}/api/v1/fitness/reports/weekly`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "weekly_alex_2026_12_07_csv",
      },
      body: JSON.stringify({
        clientId: "client_alex_99",
        coachId: "coach_sarah_01",
        weekStart: "2026-12-07",
        format: "csv",
      }),
    });
    assert.equal(enqueueRes.status, 202);
    const enqueueBody = await enqueueRes.json();
    const { jobId, pollUrl } = enqueueBody.data;
    assert.equal(enqueueBody.data.status, "queued");
    assert.equal(enqueueBody.data.progressPercent, 0);
    assert.ok(enqueueRes.headers.get("location").includes(jobId));

    // Poll while still queued (what the user sees before worker finishes)
    const pollPending = await fetch(`${baseUrl}${pollUrl}`);
    assert.equal(pollPending.status, 200);
    assert.equal((await pollPending.json()).data.status, "queued");

    // Background worker drains queue
    await fitnessReportQueue.drainPending();

    // Poll after completion
    const pollDone = await fetch(`${baseUrl}${pollUrl}`);
    assert.equal(pollDone.status, 200);
    const doneJob = (await pollDone.json()).data;
    assert.equal(doneJob.status, "completed");
    assert.equal(doneJob.progressPercent, 100);
    assert.equal(doneJob.result.metrics.totalSessionsCompleted, 2);
    assert.equal(doneJob.result.metrics.totalVolumeLoadKg, 6400);
    assert.ok(doneJob.result.csvContent.includes("client_alex_99,2026-12-07,2,6400"));

    reportLines.push(
      `[PASS] Async Enqueue & UI Polling: 202 queued -> 100% completed | 2 sessions, 6400 kg volume, CSV ready`
    );
  });

  it("IDEMPOTENCY: double-submit returns existing jobId (200 replay) and prevents duplicate report execution", async () => {
    const reqBody = JSON.stringify({
      clientId: "client_alex_99",
      coachId: "coach_sarah_01",
      weekStart: "2026-12-07",
      format: "json",
    });

    const first = await fetch(`${baseUrl}/api/v1/fitness/reports/weekly`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "dup_tap_guard_01",
      },
      body: reqBody,
    });
    assert.equal(first.status, 202);
    const firstData = (await first.json()).data;
    assert.equal(firstData.idempotentReplay, false);

    // Coach double-clicks "Generate Report" -> returns same jobId with idempotentReplay: true
    const second = await fetch(`${baseUrl}/api/v1/fitness/reports/weekly`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "dup_tap_guard_01",
      },
      body: reqBody,
    });
    assert.equal(second.status, 200);
    const secondData = (await second.json()).data;
    assert.equal(secondData.idempotentReplay, true);
    assert.equal(secondData.jobId, firstData.jobId);

    await fitnessReportQueue.drainPending();
    // Even if worker re-runs processJob on same key, execution-level idempotency reuses persisted report
    await fitnessReportQueue.processJob(firstData.jobId);
    assert.equal(fitnessReportQueue.executionCountByKey.get("dup_tap_guard_01"), 1);

    reportLines.push(
      `[PASS] Idempotency: duplicate POST returned same jobId=${firstData.jobId} (idempotentReplay=true, execs=1)`
    );
  });

  it("RETRIES & EXPONENTIAL BACKOFF: recovers automatically after 2 transient export timeouts on attempt 3", async () => {
    fitnessReportQueue.transientFailuresRemaining = 2;

    const res = await fetch(`${baseUrl}/api/v1/fitness/reports/weekly`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: "client_alex_99",
        coachId: "coach_sarah_01",
        weekStart: "2026-12-07",
      }),
    });
    const { jobId } = (await res.json()).data;

    await fitnessReportQueue.drainPending();
    const job = fitnessReportQueue.getJob(jobId);

    assert.equal(job.status, "completed");
    assert.equal(job.attempt, 3);
    assert.equal(job.attemptsHistory.length, 3);
    assert.equal(job.attemptsHistory[0].outcome, "failed");
    assert.equal(job.attemptsHistory[1].outcome, "failed");
    assert.equal(job.attemptsHistory[2].outcome, "succeeded");

    reportLines.push(
      "[PASS] Retries & Backoff: recovered on attempt 3/3 after 2 transient ETIMEDOUT errors"
    );
  });

  it("EDGE CASE (Dead-Letter Queue & Poison-Pill Short-Circuit): moves exhausted/permanent failures to DLQ and replays cleanly", async () => {
    // Part A: Persistent transient outage (5 failures > maxAttempts=3) -> DLQ -> Replay
    fitnessReportQueue.transientFailuresRemaining = 5;

    const r1 = await fetch(`${baseUrl}/api/v1/fitness/reports/weekly`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: "client_alex_99",
        coachId: "coach_sarah_01",
        weekStart: "2026-12-07",
      }),
    });
    const job1Id = (await r1.json()).data.jobId;
    await fitnessReportQueue.drainPending();

    const dlqRes = await fetch(`${baseUrl}/api/v1/fitness/jobs/dlq`);
    const dlqBody = await dlqRes.json();
    assert.equal(dlqBody.data.count, 1);
    assert.equal(dlqBody.data.jobs[0].jobId, job1Id);
    assert.equal(dlqBody.data.jobs[0].status, "dead_letter");

    // Outage clears -> replay job from DLQ -> succeeds cleanly!
    fitnessReportQueue.transientFailuresRemaining = 0;
    const replayRes = await fetch(`${baseUrl}/api/v1/fitness/jobs/${job1Id}/replay`, {
      method: "POST",
    });
    assert.equal(replayRes.status, 200);
    assert.equal((await replayRes.json()).data.status, "completed");
    assert.equal(fitnessReportQueue.getDlq().length, 0);

    // Part B: Permanent non-retryable poison pill skips wasted retries and moves to DLQ on attempt 1
    fitnessReportQueue.simulatePermanentError = true;
    const r2 = await fetch(`${baseUrl}/api/v1/fitness/reports/weekly`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "poison_pill_1" },
      body: JSON.stringify({
        clientId: "client_archived",
        coachId: "coach_sarah_01",
        weekStart: "2026-12-07",
      }),
    });
    const job2Id = (await r2.json()).data.jobId;
    await fitnessReportQueue.drainPending();

    const poisonJob = fitnessReportQueue.getJob(job2Id);
    assert.equal(poisonJob.status, "dead_letter");
    assert.equal(poisonJob.attempt, 1); // Short-circuited without wasting attempts 2 and 3!
    assert.equal(poisonJob.lastError.code, "PERMANENT_CLIENT_ARCHIVED");

    reportLines.push(
      "[PASS] Edge Case (DLQ & Poison Pill): exhausted job -> DLQ -> replayed to completed; permanent error short-circuited at attempt 1"
    );
  });
});
