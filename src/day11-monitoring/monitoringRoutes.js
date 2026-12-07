const express = require("express");
const { z } = require("zod");
const validate = require("../middlewares/validate");
const { SUPPORTED_WINDOWS } = require("./monitoringCacheService");

const summaryQuerySchema = z.object({
  service: z.string().trim().min(1).default("payment-api"),
  window: z.enum(SUPPORTED_WINDOWS).default("1h"),
});

const metricsQuerySchema = z.object({
  service: z.string().trim().min(1).default("payment-api"),
  window: z.enum(SUPPORTED_WINDOWS).default("1h"),
});

const updateThresholdsSchema = z.object({
  service: z.string().trim().min(1).default("payment-api"),
  latency_threshold_ms: z.number().positive(),
  error_rate_threshold_percent: z.number().min(0).max(100),
  enabled: z.boolean(),
});

/**
 * Creates Express router for API Monitoring Dashboard with Redis Cache-Aside support.
 * @param {import("./monitoringCacheService").MonitoringStore} monitoringStore
 */
function createMonitoringRouter(monitoringStore) {
  const router = express.Router();

  /**
   * GET /api/v1/monitoring/summary
   * Read-heavy dashboard endpoint backed by Redis Cache-Aside (`monitoring:summary:v1:<service>:<window>`).
   */
  router.get(
    "/monitoring/summary",
    validate({ query: summaryQuerySchema }),
    async (req, res, next) => {
      try {
        const { service, window } = summaryQuerySchema.parse(req.query);
        const { summary, cacheStatus, cacheKey, ttlRemaining } =
          await monitoringStore.getSummaryCached(service, window);

        res.setHeader("X-Cache", cacheStatus);
        res.setHeader("X-Cache-Key", cacheKey);
        if (ttlRemaining > 0) {
          res.setHeader("X-Cache-TTL", String(ttlRemaining));
        }

        res.json({
          ...summary,
          cache: {
            status: cacheStatus,
            key: cacheKey,
            ttlRemainingSeconds: ttlRemaining,
          },
          requestId: req.id,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  /**
   * GET /api/v1/monitoring/metrics
   */
  router.get(
    "/monitoring/metrics",
    validate({ query: metricsQuerySchema }),
    (req, res) => {
      const { service, window } = metricsQuerySchema.parse(req.query);
      const samples = monitoringStore.getSnapshots(service).slice(0, 20);
      res.json({
        service,
        window,
        metrics: samples,
        requestId: req.id,
      });
    }
  );

  /**
   * GET /api/v1/alerts/thresholds
   */
  router.get("/alerts/thresholds", (req, res) => {
    const service = req.query.service || "payment-api";
    res.json({
      ...monitoringStore.getThresholds(service),
      requestId: req.id,
    });
  });

  /**
   * PUT /api/v1/alerts/thresholds
   * Updates thresholds and immediately invalidates Redis summary cache keys for the service.
   */
  router.put(
    "/alerts/thresholds",
    validate({ body: updateThresholdsSchema }),
    async (req, res, next) => {
      try {
        const { service, latency_threshold_ms, error_rate_threshold_percent, enabled } =
          req.body;

        const result = await monitoringStore.updateThresholds(service, {
          latency_threshold_ms,
          error_rate_threshold_percent,
          enabled,
        });

        res.json({
          message: "Thresholds updated and summary cache invalidated",
          service,
          thresholds: result.thresholds,
          cacheInvalidation: {
            invalidatedKeys: result.invalidatedKeys,
            keysAttempted: result.keysAttempted,
          },
          requestId: req.id,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

module.exports = { createMonitoringRouter };
