const express = require("express");
const { z } = require("zod");
const validate = require("../middlewares/validate");
const { NotFoundError } = require("../errors/AppError");

const enqueueWeeklyReportSchema = z.object({
  clientId: z.string().trim().min(3),
  coachId: z.string().trim().min(3),
  weekStart: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "weekStart must be YYYY-MM-DD"),
  format: z.enum(["json", "csv"]).default("json"),
});

const jobIdParamsSchema = z.object({
  jobId: z.string().trim().regex(/^job_[a-zA-Z0-9_-]+$/, "Invalid jobId"),
});

/**
 * Express routes for Fitness Coaching Async Background Jobs & Reports.
 * @param {import("./fitnessReportQueue").FitnessReportJobQueue} reportQueue
 */
function createFitnessJobRouter(reportQueue) {
  const router = express.Router();

  /**
   * POST /api/v1/fitness/reports/weekly
   * Enqueues asynchronous weekly progress report generation (202 Accepted) or
   * returns existing job on idempotent replay (200 OK).
   */
  router.post(
    "/reports/weekly",
    validate({ body: enqueueWeeklyReportSchema }),
    (req, res) => {
      const idempotencyKey = req.headers["idempotency-key"];
      const { job, idempotentReplay } = reportQueue.enqueueWeeklyReport({
        ...req.body,
        idempotencyKey: typeof idempotencyKey === "string" ? idempotencyKey : undefined,
      });

      const pollUrl = `/api/v1/fitness/jobs/${job.jobId}`;
      res.setHeader("Location", pollUrl);

      res.status(idempotentReplay ? 200 : 202).json({
        success: true,
        data: {
          jobId: job.jobId,
          jobType: job.jobType,
          idempotencyKey: job.idempotencyKey,
          idempotentReplay,
          status: job.status,
          progressPercent: job.progressPercent,
          uiMessage: job.uiMessage,
          pollUrl,
        },
        meta: { requestId: req.id },
      });
    }
  );

  /**
   * GET /api/v1/fitness/jobs/dlq
   * Lists jobs moved to the Dead-Letter Queue after exhausting retries.
   */
  router.get("/jobs/dlq", (req, res) => {
    const items = reportQueue.getDlq();
    res.json({
      success: true,
      data: {
        count: items.length,
        jobs: items,
      },
      meta: { requestId: req.id },
    });
  });

  /**
   * GET /api/v1/fitness/jobs/:jobId
   * Polled by client UI to render live progress (`queued`, `processing`, `retrying`, `completed`, `dead_letter`).
   */
  router.get(
    "/jobs/:jobId",
    validate({ params: jobIdParamsSchema }),
    (req, res, next) => {
      try {
        const job = reportQueue.getJob(req.params.jobId);
        if (!job) {
          throw new NotFoundError(`Background job '${req.params.jobId}' not found`);
        }
        res.json({
          success: true,
          data: job,
          meta: { requestId: req.id },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * POST /api/v1/fitness/jobs/:jobId/replay
   * Replays a dead-lettered job after transient outage recovery.
   */
  router.post(
    "/jobs/:jobId/replay",
    validate({ params: jobIdParamsSchema }),
    async (req, res, next) => {
      try {
        const replayed = await reportQueue.replayFromDlq(req.params.jobId);
        if (!replayed) {
          throw new NotFoundError(
            `Dead-letter job '${req.params.jobId}' not found in DLQ`
          );
        }
        res.json({
          success: true,
          data: replayed,
          meta: { requestId: req.id },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

module.exports = { createFitnessJobRouter };
