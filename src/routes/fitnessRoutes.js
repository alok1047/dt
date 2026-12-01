const express = require("express");
const crypto = require("crypto");
const validate = require("../middlewares/validate");
const {
  createWorkoutPlanSchema,
  logProgressSchema,
  getAnalyticsParamsSchema,
  getAnalyticsQuerySchema,
} = require("../schemas/fitnessSchemas");
const {
  calculatePlannedAnalytics,
  calculateSessionAnalytics,
  summarizeClientAnalytics,
} = require("../utils/fitnessAnalytics");

const router = express.Router();

// In-memory data repositories (for prototyping and demonstration)
const workoutPlans = new Map();
const progressLogs = [];

/**
 * Helper: Reset in-memory data (useful for test isolations)
 */
function resetFitnessData() {
  workoutPlans.clear();
  progressLogs.length = 0;
}

/**
 * POST /api/v1/fitness/workout-plans
 * Prototype endpoint: Create a validated workout plan
 */
router.post(
  "/workout-plans",
  validate({ body: createWorkoutPlanSchema }),
  (req, res, next) => {
    try {
      const planData = req.body;
      const planId = `plan_${crypto.randomUUID()}`;

      const createdPlan = {
        planId,
        ...planData,
        analytics: calculatePlannedAnalytics(planData.exercises),
        createdAt: new Date().toISOString(),
      };

      workoutPlans.set(planId, createdPlan);

      res.status(201).json({
        success: true,
        data: createdPlan,
        meta: {
          requestId: req.id,
          message: "Workout plan created and validated successfully",
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /api/v1/fitness/progress-logs
 * Prototype endpoint: Log completed workout session & compute progress analytics
 */
router.post(
  "/progress-logs",
  validate({ body: logProgressSchema }),
  (req, res, next) => {
    try {
      const logData = req.body;
      const logId = `log_${crypto.randomUUID()}`;

      const progressEntry = {
        logId,
        ...logData,
        computedAnalytics: calculateSessionAnalytics(logData),
        loggedAt: new Date().toISOString(),
      };

      progressLogs.push(progressEntry);

      res.status(201).json({
        success: true,
        data: progressEntry,
        meta: {
          requestId: req.id,
          message: "Workout session progress recorded and analyzed successfully",
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * GET /api/v1/fitness/analytics/:clientId
 * Prototype endpoint: Retrieve aggregated progress analytics for a client
 */
router.get(
  "/analytics/:clientId",
  validate({ params: getAnalyticsParamsSchema, query: getAnalyticsQuerySchema }),
  (req, res, next) => {
    try {
      const { clientId } = req.params;
      const { timeframe, metric } = req.query;

      const clientLogs = progressLogs.filter((log) => log.clientId === clientId);
      const summary = summarizeClientAnalytics(clientLogs);

      res.json({
        success: true,
        data: {
          clientId,
          timeframe,
          metric,
          summary,
          recentSessions: clientLogs.slice(-5),
        },
        meta: {
          requestId: req.id,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = {
  router,
  resetFitnessData,
  workoutPlans,
  progressLogs,
};
