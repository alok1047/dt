const crypto = require("crypto");
const { summarizeClientAnalytics } = require("../utils/fitnessAnalytics");

/**
 * FitnessReportJobQueue (Day 16 - Queue & Background Jobs)
 * Context: Fitness Coaching App (Workout Plans and Progress Analytics)
 *
 * Asynchronous Task: `fitness.weekly_report.generate`
 * Computes an athlete's weekly progressive overload, ACWR (Acute-to-Chronic Workload Ratio),
 * readiness status, and CSV/JSON export without blocking HTTP request handlers.
 *
 * Guarantees:
 * - Enqueue & Execution Idempotency via `idempotencyKey` (safe against double-submits & retries)
 * - Exponential Backoff + Jitter retries (`baseBackoffMs * 2^(attempt-1) + jitter`)
 * - Permanent error short-circuit + Dead-Letter Queue (`dlq`) after `maxAttempts`
 * - Live UI progress states (`queued` -> `processing` -> `retrying` -> `completed` | `dead_letter`)
 */
class FitnessReportJobQueue {
  constructor(options = {}) {
    this.progressLogsProvider = options.progressLogsProvider || (() => []);
    this.maxAttempts = options.maxAttempts || 3;
    this.baseBackoffMs = options.baseBackoffMs || 25;
    this.maxBackoffMs = options.maxBackoffMs || 500;

    this.jobs = new Map(); // jobId -> job record
    this.jobsByIdempotencyKey = new Map(); // idempotencyKey -> jobId
    this.reportsByKey = new Map(); // idempotencyKey -> persisted report artifact
    this.dlq = []; // dead-lettered job records
    this.pendingQueue = []; // queue of jobIds waiting to run

    // Failure simulation hooks for automated testing
    this.transientFailuresRemaining = 0;
    this.simulatePermanentError = false;
    this.executionCountByKey = new Map();
  }

  reset() {
    this.jobs.clear();
    this.jobsByIdempotencyKey.clear();
    this.reportsByKey.clear();
    this.dlq.length = 0;
    this.pendingQueue.length = 0;
    this.transientFailuresRemaining = 0;
    this.simulatePermanentError = false;
    this.executionCountByKey.clear();
  }

  /**
   * Computes Acute-to-Chronic Workload Ratio (ACWR) and readiness classification
   * from a client's logged workout sessions.
   */
  computeWeeklyProgressReport({ clientId, coachId, weekStart, format }) {
    const allLogs = this.progressLogsProvider().filter((l) => l.clientId === clientId);
    const weekStartMs = Date.parse(`${weekStart}T00:00:00.000Z`);
    const weekEndMs = weekStartMs + 7 * 24 * 60 * 60 * 1000 - 1;
    const chronicStartMs = weekStartMs - 21 * 24 * 60 * 60 * 1000;

    const acuteLogs = allLogs.filter((l) => {
      const ts = Date.parse(l.sessionDate);
      return ts >= weekStartMs && ts <= weekEndMs;
    });

    const chronicLogs = allLogs.filter((l) => {
      const ts = Date.parse(l.sessionDate);
      return ts >= chronicStartMs && ts <= weekEndMs;
    });

    const acuteSummary = summarizeClientAnalytics(acuteLogs);
    const acuteStrain = acuteLogs.reduce(
      (sum, l) => sum + (l.computedAnalytics?.trainingStrainIndex || 0),
      0
    );
    const chronicWeeklyAvgStrain =
      chronicLogs.reduce((sum, l) => sum + (l.computedAnalytics?.trainingStrainIndex || 0), 0) / 4;

    const acwrRatio =
      chronicWeeklyAvgStrain > 0
        ? Number((acuteStrain / chronicWeeklyAvgStrain).toFixed(2))
        : acuteStrain > 0
          ? 1.0
          : 0;

    const readinessStatus =
      acwrRatio > 1.5
        ? "high_fatigue_deload_recommended"
        : acwrRatio >= 0.8
          ? "optimal_progressive_overload"
          : "undertrained_increase_stimulus";

    const report = {
      reportId: `rep_${crypto.randomUUID().slice(0, 8)}`,
      clientId,
      coachId,
      weekStart,
      format,
      metrics: {
        ...acuteSummary,
        acuteTrainingStrain: Number(acuteStrain.toFixed(1)),
        acwrRatio,
        readinessStatus,
      },
      generatedAt: new Date().toISOString(),
    };

    if (format === "csv") {
      report.csvContent = [
        "clientId,weekStart,sessions,totalVolumeLoadKg,avgRpe,acwrRatio,readinessStatus",
        `${clientId},${weekStart},${acuteSummary.totalSessionsCompleted},${acuteSummary.totalVolumeLoadKg},${acuteSummary.averagePerceivedRpe},${acwrRatio},${readinessStatus}`,
      ].join("\n");
    }

    return report;
  }

  /**
   * Enqueues `fitness.weekly_report.generate` with strict idempotency.
   * If an active or completed job already exists for `idempotencyKey`, returns it instead of duplicating.
   */
  enqueueWeeklyReport({ clientId, coachId, weekStart, format = "json", idempotencyKey }) {
    const resolvedKey =
      idempotencyKey && idempotencyKey.trim().length > 0
        ? idempotencyKey.trim()
        : `${clientId}:${weekStart}:${format}`;

    const existingJobId = this.jobsByIdempotencyKey.get(resolvedKey);
    if (existingJobId) {
      const existingJob = this.jobs.get(existingJobId);
      if (existingJob && existingJob.status !== "dead_letter") {
        return { job: existingJob, idempotentReplay: true };
      }
    }

    const jobId = `job_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const job = {
      jobId,
      jobType: "fitness.weekly_report.generate",
      idempotencyKey: resolvedKey,
      payload: { clientId, coachId, weekStart, format },
      attempt: 0,
      maxAttempts: this.maxAttempts,
      status: "queued",
      progressPercent: 0,
      uiMessage: "Queued for weekly progress calculation...",
      nextRetryAt: null,
      attemptsHistory: [],
      result: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };

    this.jobs.set(jobId, job);
    this.jobsByIdempotencyKey.set(resolvedKey, jobId);
    this.pendingQueue.push(jobId);

    return { job, idempotentReplay: false };
  }

  getBackoffDelayMs(attempt) {
    const exp = Math.min(
      this.baseBackoffMs * Math.pow(2, Math.max(0, attempt - 1)),
      this.maxBackoffMs
    );
    const jitter = Math.floor(Math.random() * 5);
    return exp + jitter;
  }

  /**
   * Executes one queued job with retry/backoff and dead-letter handling.
   */
  async processJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;

    while (job.attempt < job.maxAttempts) {
      job.attempt += 1;
      job.status = "processing";
      job.progressPercent = 50;
      job.uiMessage = `Computing progressive overload & ACWR readiness (attempt ${job.attempt}/${job.maxAttempts})...`;
      job.updatedAt = new Date().toISOString();

      try {
        // Execution-level idempotency: if report artifact already persisted for this key, reuse it
        if (this.reportsByKey.has(job.idempotencyKey)) {
          const cachedReport = this.reportsByKey.get(job.idempotencyKey);
          job.status = "completed";
          job.progressPercent = 100;
          job.uiMessage = "Weekly progress report ready.";
          job.result = cachedReport;
          job.updatedAt = new Date().toISOString();
          return job;
        }

        const prevExecs = this.executionCountByKey.get(job.idempotencyKey) || 0;
        this.executionCountByKey.set(job.idempotencyKey, prevExecs + 1);

        if (this.simulatePermanentError) {
          const permErr = new Error("Client profile archived; permanent non-retryable failure");
          permErr.retryable = false;
          permErr.code = "PERMANENT_CLIENT_ARCHIVED";
          throw permErr;
        }

        if (this.transientFailuresRemaining > 0) {
          this.transientFailuresRemaining -= 1;
          const transErr = new Error("Transient export storage timeout (ETIMEDOUT)");
          transErr.retryable = true;
          transErr.code = "ETIMEDOUT";
          throw transErr;
        }

        const report = this.computeWeeklyProgressReport(job.payload);
        this.reportsByKey.set(job.idempotencyKey, report);

        job.attemptsHistory.push({
          attempt: job.attempt,
          outcome: "succeeded",
          timestamp: new Date().toISOString(),
        });
        job.status = "completed";
        job.progressPercent = 100;
        job.uiMessage = "Weekly progress report ready.";
        job.nextRetryAt = null;
        job.result = report;
        job.updatedAt = new Date().toISOString();
        return job;
      } catch (err) {
        const isRetryable = err.retryable !== false;
        job.lastError = {
          code: err.code || "JOB_EXECUTION_ERROR",
          message: err.message,
          retryable: isRetryable,
        };
        job.attemptsHistory.push({
          attempt: job.attempt,
          outcome: "failed",
          code: job.lastError.code,
          message: err.message,
          timestamp: new Date().toISOString(),
        });

        if (!isRetryable || job.attempt >= job.maxAttempts) {
          job.status = "dead_letter";
          job.progressPercent = 100;
          job.uiMessage = `Report generation failed after ${job.attempt} attempt(s) and moved to Dead-Letter Queue.`;
          job.deadLetteredAt = new Date().toISOString();
          job.updatedAt = job.deadLetteredAt;
          this.dlq.push(job);
          return job;
        }

        const delayMs = this.getBackoffDelayMs(job.attempt);
        job.status = "retrying";
        job.progressPercent = 35;
        job.nextRetryAt = new Date(Date.now() + delayMs).toISOString();
        job.uiMessage = `Transient error (${job.lastError.code}); retrying attempt ${job.attempt + 1}/${job.maxAttempts}...`;
        job.updatedAt = new Date().toISOString();

        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    return job;
  }

  /**
   * Drains all pending jobs in the queue.
   */
  async drainPending() {
    const processed = [];
    while (this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift();
      processed.push(await this.processJob(nextId));
    }
    return processed;
  }

  /**
   * Replays a dead-lettered job back through the worker after root cause is fixed.
   */
  async replayFromDlq(jobId) {
    const idx = this.dlq.findIndex((j) => j.jobId === jobId);
    if (idx === -1) return null;

    const job = this.dlq.splice(idx, 1)[0];
    job.attempt = 0;
    job.status = "queued";
    job.progressPercent = 0;
    job.lastError = null;
    job.nextRetryAt = null;
    job.uiMessage = "Replayed from Dead-Letter Queue; queued for processing...";
    job.updatedAt = new Date().toISOString();

    return this.processJob(job.jobId);
  }

  getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  getDlq() {
    return [...this.dlq];
  }
}

module.exports = { FitnessReportJobQueue };
