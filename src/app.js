const express = require("express");
const requestIdMiddleware = require("./middlewares/requestId");
const { requestLoggerMiddleware } = require("./middlewares/logger");
const securityHeadersMiddleware = require("./middlewares/securityHeaders");
const { notFoundHandler, errorHandler } = require("./middlewares/errorHandler");
const { router: fitnessRouter, progressLogs } = require("./routes/fitnessRoutes");
const { FitnessReportJobQueue } = require("./day16-jobs/fitnessReportQueue");
const { createFitnessJobRouter } = require("./day16-jobs/fitnessJobRoutes");
const { transitRouter } = require("./day6-auth/transitRoutes");
const { movieRouter } = require("./day8-movies/movieRoutes");
const { ecommerceRouter } = require("./day10-ecommerce/ecommerceRoutes");
const { MonitoringStore } = require("./day11-monitoring/monitoringCacheService");
const { createMonitoringRouter } = require("./day11-monitoring/monitoringRoutes");
const { TelemetryIngestQueue } = require("./day15-system-design/telemetryIngestionQueue");
const { PrivateDocumentStore } = require("./day14-documents/documentStorage");
const { createDocumentRouter } = require("./day14-documents/documentRoutes");

function createApp(options = {}) {
  const app = express();
  app.disable("x-powered-by");

  // 1. Defensive security headers & JSON parsing middleware
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: "1mb" }));

  // 2. Custom Middleware 1: Request ID generation & propagation
  app.use(requestIdMiddleware);

  // 3. Custom Middleware 2: Structured Request Logging with correlated req.id
  app.use(requestLoggerMiddleware({ silent: options.silentLogger || false }));

  // 4. Fitness Coaching App Routes (Days 4 & 16 Context)
  app.use("/api/v1/fitness", fitnessRouter);
  const fitnessReportQueue =
    options.fitnessReportQueue ||
    new FitnessReportJobQueue({
      progressLogsProvider: () => progressLogs,
    });
  app.use("/api/v1/fitness", createFitnessJobRouter(fitnessReportQueue));

  // 5. Public Transport Companion Auth & Transit Routes (Day 6 Context)
  app.use("/api/v1/auth", transitRouter);
  app.use("/api/v1/transit", transitRouter);

  // 6. Movie Discovery App Routes (Day 8 Context)
  app.use("/api/v1/movies", movieRouter);

  // 7. E-Commerce Analytics Panel Routes (Day 10 Context)
  app.use("/api/v1/ecommerce", ecommerceRouter);

  // 8. API Monitoring Dashboard Routes with Redis Caching & Bounded Ingest Queue (Days 11 & 15)
  const monitoringStore =
    options.monitoringStore ||
    new MonitoringStore({
      redis: options.redisClient || null,
      ttlSeconds: options.monitoringCacheTtlSeconds,
    });
  const ingestQueue =
    options.ingestQueue ||
    new TelemetryIngestQueue(monitoringStore, {
      maxQueueDepth: options.maxIngestQueueDepth,
      shardCount: options.ingestShardCount,
    });
  app.use("/api/v1", createMonitoringRouter(monitoringStore, ingestQueue));

  // 9. Document Approval Workflow & Safe File Storage (Day 14 Context)
  const documentStore =
    options.documentStore ||
    new PrivateDocumentStore({
      storageRoot: options.documentStorageRoot,
      maxFileSizeBytes: options.maxDocumentSizeBytes,
    });
  app.use("/api/v1/documents", createDocumentRouter(documentStore));

  // Health check endpoint
  app.get("/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString(), requestId: req.id });
  });

  // 6. 404 Not Found Middleware
  app.use(notFoundHandler);

  // 7. Centralized Error Handling Middleware
  app.use(errorHandler);

  return app;
}

module.exports = createApp;
