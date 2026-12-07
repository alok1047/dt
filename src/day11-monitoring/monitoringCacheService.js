/**
 * Monitoring Cache & Aggregation Service (Day 11 - Redis Caching)
 * Context: API Monitoring Dashboard (latency, error rate, and alert thresholds)
 *
 * Cache Strategy:
 * - Cache-Aside (Lazy Loading) on read-heavy `GET /api/v1/monitoring/summary`
 * - Key format: `monitoring:summary:v1:<service>:<window>`
 * - TTL: 30 seconds (`EX 30`) for bounded dashboard staleness
 * - Write Invalidation: `DEL` all window keys for `<service>` when alert thresholds
 *   change (`PUT /api/v1/alerts/thresholds`) or new snapshots are ingested
 * - Fail-Open Degradation: falls back to source aggregation if Redis is unavailable
 */

const DEFAULT_TTL_SECONDS = 30;
const SUPPORTED_WINDOWS = ["15m", "1h", "24h"];

function buildSummaryCacheKey(service = "payment-api", window = "1h") {
  return `monitoring:summary:v1:${service}:${window}`;
}

/**
 * Generates realistic baseline metric snapshots for a monitored service.
 */
function createSeedSnapshots() {
  const now = Date.now();
  const snapshots = [];
  for (let i = 0; i < 1000; i++) {
    const latency = 120 + (i % 7) * 10; // avg ~150, max 180
    snapshots.push({
      service: "payment-api",
      timestamp: new Date(now - i * 60 * 1000).toISOString(),
      latency_ms: latency,
      error_rate_percent: i % 5 === 0 ? 2.0 : 1.5, // avg 1.6%
      requests: 10,
    });
  }
  return snapshots;
}

class MonitoringStore {
  constructor(options = {}) {
    this.redis = options.redis || null;
    this.ttlSeconds = options.ttlSeconds || DEFAULT_TTL_SECONDS;
    this.aggregationCalls = 0;

    this.thresholdsByService = new Map([
      [
        "payment-api",
        {
          latency_threshold_ms: 500,
          error_rate_threshold_percent: 5,
          enabled: true,
        },
      ],
    ]);

    this.snapshotsByService = new Map([["payment-api", createSeedSnapshots()]]);
  }

  setRedisClient(redisClient) {
    this.redis = redisClient;
  }

  reset() {
    this.aggregationCalls = 0;
    this.thresholdsByService.set("payment-api", {
      latency_threshold_ms: 500,
      error_rate_threshold_percent: 5,
      enabled: true,
    });
    this.snapshotsByService.set("payment-api", createSeedSnapshots());
  }

  getThresholds(service = "payment-api") {
    return (
      this.thresholdsByService.get(service) || {
        latency_threshold_ms: 500,
        error_rate_threshold_percent: 5,
        enabled: true,
      }
    );
  }

  getSnapshots(service = "payment-api") {
    return this.snapshotsByService.get(service) || [];
  }

  /**
   * Simulates source-of-truth DB/time-series aggregation (sorting latencies for p95,
   * computing mean latency, error rate, and evaluating against alert thresholds).
   */
  computeSummaryFromSource(service = "payment-api", window = "1h") {
    this.aggregationCalls++;
    const snapshots = this.getSnapshots(service);
    const thresholds = this.getThresholds(service);

    const windowMinutes = window === "15m" ? 15 : window === "24h" ? 1440 : 60;
    const cutoffMs = Date.now() - windowMinutes * 60 * 1000;
    const windowSamples = snapshots.filter((s) => Date.parse(s.timestamp) >= cutoffMs);
    const activeSamples = windowSamples.length > 0 ? windowSamples : snapshots;

    const sortedLatencies = activeSamples
      .map((s) => s.latency_ms)
      .sort((a, b) => a - b);

    const sumLatency = sortedLatencies.reduce((acc, v) => acc + v, 0);
    const average = sortedLatencies.length > 0 ? Math.round(sumLatency / sortedLatencies.length) : 0;
    const p95Index = Math.max(0, Math.ceil(sortedLatencies.length * 0.95) - 1);
    const p95 = sortedLatencies.length > 0 ? sortedLatencies[p95Index] : 0;

    const sumErrorRate = activeSamples.reduce((acc, s) => acc + s.error_rate_percent, 0);
    const errorRatePercent =
      activeSamples.length > 0
        ? Number((sumErrorRate / activeSamples.length).toFixed(2))
        : 0;

    const totalRequests = activeSamples.reduce((acc, s) => acc + (s.requests || 0), 0);

    const breached =
      thresholds.enabled &&
      (p95 > thresholds.latency_threshold_ms ||
        errorRatePercent > thresholds.error_rate_threshold_percent);

    return {
      service,
      window,
      status: breached ? "degraded" : "healthy",
      latency_ms: { average, p95 },
      error_rate_percent: errorRatePercent,
      total_requests: totalRequests,
      alert_thresholds: thresholds,
      computedAt: new Date().toISOString(),
    };
  }

  /**
   * Cache-Aside read for `/api/v1/monitoring/summary`
   */
  async getSummaryCached(service = "payment-api", window = "1h") {
    const cacheKey = buildSummaryCacheKey(service, window);

    if (this.redis) {
      try {
        const cachedRaw = await this.redis.get(cacheKey);
        if (cachedRaw) {
          const ttlRemaining = await this.redis.ttl(cacheKey);
          return {
            summary: JSON.parse(cachedRaw),
            cacheStatus: "HIT",
            cacheKey,
            ttlRemaining,
          };
        }
      } catch {
        // Fail-open: degrade gracefully to direct computation if Redis errors
        const summary = this.computeSummaryFromSource(service, window);
        return {
          summary,
          cacheStatus: "BYPASS",
          cacheKey,
          ttlRemaining: 0,
        };
      }
    }

    // Cache MISS -> compute from source, populate Redis with TTL
    const summary = this.computeSummaryFromSource(service, window);
    if (this.redis) {
      try {
        await this.redis.set(cacheKey, JSON.stringify(summary), "EX", this.ttlSeconds);
      } catch {
        return {
          summary,
          cacheStatus: "BYPASS",
          cacheKey,
          ttlRemaining: 0,
        };
      }
    }

    return {
      summary,
      cacheStatus: this.redis ? "MISS" : "BYPASS",
      cacheKey,
      ttlRemaining: this.redis ? this.ttlSeconds : 0,
    };
  }

  /**
   * Updates alert thresholds and explicitly invalidates all cached summary windows for the service.
   */
  async updateThresholds(service = "payment-api", nextThresholds) {
    this.thresholdsByService.set(service, nextThresholds);
    const keysToInvalidate = SUPPORTED_WINDOWS.map((w) => buildSummaryCacheKey(service, w));

    let invalidatedKeys = 0;
    if (this.redis) {
      try {
        invalidatedKeys = await this.redis.del(...keysToInvalidate);
      } catch {
        invalidatedKeys = 0;
      }
    }

    return {
      thresholds: nextThresholds,
      invalidatedKeys,
      keysAttempted: keysToInvalidate,
    };
  }

  /**
   * Ingests a new metric snapshot and invalidates cached summaries so spikes surface immediately.
   */
  async ingestSnapshot(service = "payment-api", snapshot) {
    const current = this.getSnapshots(service);
    current.unshift({ service, timestamp: new Date().toISOString(), ...snapshot });
    this.snapshotsByService.set(service, current);

    const keysToInvalidate = SUPPORTED_WINDOWS.map((w) => buildSummaryCacheKey(service, w));
    if (this.redis) {
      try {
        await this.redis.del(...keysToInvalidate);
      } catch {
        // Non-fatal: TTL bounds staleness if Redis is temporarily unavailable
      }
    }
  }
}

module.exports = {
  DEFAULT_TTL_SECONDS,
  SUPPORTED_WINDOWS,
  buildSummaryCacheKey,
  MonitoringStore,
};
