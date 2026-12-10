const crypto = require("crypto");
const { AppError } = require("../errors/AppError");

/**
 * Bounded Telemetry Ingestion Queue & Sharded Batch Worker
 * Context: API Monitoring Dashboard (latency, error rate, and alert thresholds)
 *
 * System Design Roles:
 * - Decouples bursty ingestion (`POST /api/v1/monitoring/ingest` -> 202 Accepted)
 *   from heavier DB batch persistence & compound-index updates.
 * - Enforces a Failure Boundary via `maxQueueDepth` backpressure (503 INGEST_QUEUE_FULL)
 *   so stalled downstream DB writes never OOM-crash stateless API servers.
 * - Routes events deterministically by `service` into `shardCount` partitions
 *   (simulating Kafka topic partitions / MongoDB `service_id` shard key).
 * - Isolates DB write failures into a Dead-Letter Queue (`dlq`) while cached
 *   dashboard reads remain available.
 */
class TelemetryIngestQueue {
  constructor(monitoringStore, options = {}) {
    this.monitoringStore = monitoringStore;
    this.maxQueueDepth = options.maxQueueDepth || 500;
    this.shardCount = options.shardCount || 4;
    this.queue = [];
    this.deadLetterQueue = [];
    this.triggeredAlerts = [];
    this.processedCount = 0;
    this.shedCount = 0;
    this.simulateDbFailure = false;
  }

  reset() {
    this.queue.length = 0;
    this.deadLetterQueue.length = 0;
    this.triggeredAlerts.length = 0;
    this.processedCount = 0;
    this.shedCount = 0;
    this.simulateDbFailure = false;
  }

  /**
   * Deterministic partition/shard assignment by service name (`service_id`).
   */
  getShardId(service) {
    let hash = 0;
    for (let i = 0; i < service.length; i++) {
      hash = (hash * 31 + service.charCodeAt(i)) >>> 0;
    }
    return hash % this.shardCount;
  }

  enqueue(snapshot) {
    if (this.queue.length >= this.maxQueueDepth) {
      this.shedCount += 1;
      throw new AppError(
        `Ingestion queue at capacity (${this.maxQueueDepth}). Shedding load to protect API availability.`,
        503,
        "INGEST_QUEUE_FULL",
        { maxQueueDepth: this.maxQueueDepth, retryAfterSeconds: 5 }
      );
    }

    const event = {
      eventId: `tel_${crypto.randomUUID().slice(0, 8)}`,
      shardId: this.getShardId(snapshot.service),
      enqueuedAt: new Date().toISOString(),
      ...snapshot,
    };

    this.queue.push(event);
    return {
      eventId: event.eventId,
      shardId: event.shardId,
      queueDepth: this.queue.length,
    };
  }

  /**
   * Drains up to `batchSize` events from the queue into the store and evaluates alert thresholds.
   */
  async flushBatch(batchSize = 50) {
    const batch = this.queue.splice(0, batchSize);
    if (batch.length === 0) {
      return { processed: 0, failed: 0, alertsTriggered: 0 };
    }

    if (this.simulateDbFailure) {
      for (const item of batch) {
        this.deadLetterQueue.push({
          ...item,
          failedAt: new Date().toISOString(),
          reason: "DB_WRITE_FAILED",
        });
      }
      return { processed: 0, failed: batch.length, alertsTriggered: 0 };
    }

    let alertsTriggered = 0;
    for (const item of batch) {
      await this.monitoringStore.ingestSnapshot(item.service, {
        latency_ms: item.latency_ms,
        error_rate_percent: item.error_rate_percent,
        requests: item.requests,
      });

      const thresholds = this.monitoringStore.getThresholds(item.service);
      if (
        thresholds.enabled &&
        (item.latency_ms > thresholds.latency_threshold_ms ||
          item.error_rate_percent > thresholds.error_rate_threshold_percent)
      ) {
        alertsTriggered += 1;
        this.triggeredAlerts.push({
          eventId: item.eventId,
          service: item.service,
          shardId: item.shardId,
          latency_ms: item.latency_ms,
          error_rate_percent: item.error_rate_percent,
          triggeredAt: new Date().toISOString(),
        });
      }

      this.processedCount += 1;
    }

    return { processed: batch.length, failed: 0, alertsTriggered };
  }

  getStats() {
    return {
      queueDepth: this.queue.length,
      maxQueueDepth: this.maxQueueDepth,
      shardCount: this.shardCount,
      processedCount: this.processedCount,
      shedCount: this.shedCount,
      dlqCount: this.deadLetterQueue.length,
      triggeredAlertsCount: this.triggeredAlerts.length,
    };
  }
}

module.exports = { TelemetryIngestQueue };
