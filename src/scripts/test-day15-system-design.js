/**
 * Day 15 - System Design Fundamentals Verification Suite
 * Context: API Monitoring Dashboard (latency, error rate, and alert thresholds)
 *
 * Verifies:
 * 1. Decoupled Ingestion Queue (`202 Accepted`) + deterministic `service` shard partitioning
 * 2. Batch worker drain + alert threshold evaluation (`latency_ms > threshold` triggers alert & flips status)
 * 3. Failure Boundary 1 (Backpressure): saturated queue returns `503 INGEST_QUEUE_FULL` + `Retry-After: 5`
 * 4. Failure Boundary 2 (DB Outage Isolation): failed DB batch routes to DLQ while cached dashboard reads stay `200 OK`
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const createApp = require("../app");
const { MonitoringStore, buildSummaryCacheKey } = require("../day11-monitoring/monitoringCacheService");
const { TelemetryIngestQueue } = require("../day15-system-design/telemetryIngestionQueue");

function createLightweightCache() {
  const map = new Map();
  return {
    async get(k) {
      return map.get(k) || null;
    },
    async set(k, v) {
      map.set(k, v);
      return "OK";
    },
    async ttl() {
      return 30;
    },
    async del(...keys) {
      let n = 0;
      for (const k of keys) if (map.delete(k)) n++;
      return n;
    },
    clear() {
      map.clear();
    },
  };
}

describe("Day 15 - System Design Fundamentals (API Monitoring Dashboard)", () => {
  let cache;
  let monitoringStore;
  let ingestQueue;
  let server;
  let baseUrl;
  const reportLines = [];

  before(async () => {
    cache = createLightweightCache();
    monitoringStore = new MonitoringStore({ redis: cache, ttlSeconds: 30 });
    ingestQueue = new TelemetryIngestQueue(monitoringStore, {
      maxQueueDepth: 5, // Small bound to test load-shedding boundary deterministically
      shardCount: 4,
    });

    const app = createApp({ silentLogger: true, monitoringStore, ingestQueue });
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    const outPath = path.join(__dirname, "../../test-output-day15.txt");
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf-8");
  });

  beforeEach(() => {
    cache.clear();
    monitoringStore.reset();
    ingestQueue.reset();
  });

  it("ASYNC INGEST & SHARD PARTITIONING: accepts telemetry with 202 and routes same service deterministically to same shard", async () => {
    const r1 = await fetch(`${baseUrl}/api/v1/monitoring/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: "payment-api",
        latency_ms: 140,
        error_rate_percent: 1.0,
        requests: 20,
      }),
    });
    assert.equal(r1.status, 202);
    const b1 = await r1.json();

    const r2 = await fetch(`${baseUrl}/api/v1/monitoring/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: "payment-api",
        latency_ms: 160,
        error_rate_percent: 1.2,
        requests: 25,
      }),
    });
    assert.equal(r2.status, 202);
    const b2 = await r2.json();

    assert.equal(b1.data.status, "queued");
    assert.equal(b1.data.shardId, b2.data.shardId);
    assert.equal(b2.data.queueDepth, 2);

    reportLines.push(
      `[PASS] Async Ingest & Sharding: 202 Accepted | payment-api pinned to shard=${b1.data.shardId} | queueDepth=2`
    );
  });

  it("BATCH WORKER & ALERT THRESHOLD EVALUATION: drains batch, triggers alert on spike, and invalidates summary cache", async () => {
    // Warm dashboard cache with healthy state (threshold = 500ms)
    const warmRes = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal((await warmRes.json()).status, "healthy");
    assert.ok(await cache.get(buildSummaryCacheKey("payment-api", "1h")));

    // Enqueue and drain 60 latency spikes (850ms > 500ms threshold) in batches of 5
    // (respecting maxQueueDepth=5 backpressure limit while exceeding p95 over 1000 baseline samples)
    let totalProcessed = 0;
    let totalAlerts = 0;
    for (let batch = 0; batch < 12; batch++) {
      for (let i = 0; i < 5; i++) {
        ingestQueue.enqueue({
          service: "payment-api",
          latency_ms: 850,
          error_rate_percent: 2.0,
          requests: 10,
        });
      }
      const drainResult = await ingestQueue.flushBatch(5);
      totalProcessed += drainResult.processed;
      totalAlerts += drainResult.alertsTriggered;
    }

    assert.equal(totalProcessed, 60);
    assert.equal(totalAlerts, 60);

    // Next dashboard read recomputes from source (MISS) and shows degraded status
    const summaryRes = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal(summaryRes.headers.get("x-cache"), "MISS");
    const summaryBody = await summaryRes.json();
    assert.equal(summaryBody.status, "degraded");
    assert.ok(summaryBody.latency_ms.p95 > 500);

    reportLines.push(
      `[PASS] Batch Worker & Alerts: drained 60 spikes -> p95=${summaryBody.latency_ms.p95}ms > 500ms -> status=degraded`
    );
  });

  it("FAILURE BOUNDARY 1 (Backpressure Shedding): sheds excess telemetry with 503 INGEST_QUEUE_FULL when queue hits maxQueueDepth", async () => {
    for (let i = 0; i < 5; i++) {
      const ok = await fetch(`${baseUrl}/api/v1/monitoring/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ service: "auth-api", latency_ms: 90, error_rate_percent: 0.5 }),
      });
      assert.equal(ok.status, 202);
    }

    // 6th request exceeds maxQueueDepth (5) -> shed cleanly with 503 + Retry-After
    const shedRes = await fetch(`${baseUrl}/api/v1/monitoring/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "auth-api", latency_ms: 90, error_rate_percent: 0.5 }),
    });
    assert.equal(shedRes.status, 503);
    assert.equal(shedRes.headers.get("retry-after"), "5");
    const shedBody = await shedRes.json();
    assert.equal(shedBody.error.code, "INGEST_QUEUE_FULL");
    assert.equal(ingestQueue.getStats().shedCount, 1);

    reportLines.push(
      "[PASS] Failure Boundary (Backpressure): 6th burst request shed with 503 INGEST_QUEUE_FULL + Retry-After: 5"
    );
  });

  it("FAILURE BOUNDARY 2 (DB Outage Isolation): routes failed worker batches to DLQ while cached summary reads keep serving 200 OK", async () => {
    // 1. Warm cache before DB outage
    const warm = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal(warm.status, 200);

    // 2. Enqueue new snapshot while DB is down
    await fetch(`${baseUrl}/api/v1/monitoring/ingest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ service: "payment-api", latency_ms: 210, error_rate_percent: 1.4 }),
    });

    ingestQueue.simulateDbFailure = true;
    const drain = await ingestQueue.flushBatch(10);
    assert.equal(drain.failed, 1);
    assert.equal(ingestQueue.deadLetterQueue.length, 1);

    // 3. Dashboard reads remain unaffected (served from cache HIT with 200 OK)
    const duringOutage = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal(duringOutage.status, 200);
    assert.equal(duringOutage.headers.get("x-cache"), "HIT");

    const health = await fetch(`${baseUrl}/api/v1/monitoring/system-health`);
    const healthJson = await health.json();
    assert.equal(healthJson.data.dlqCount, 1);

    reportLines.push(
      "[PASS] Failure Boundary (DB Outage Isolation): failed batch moved to DLQ (dlqCount=1) while cached GET /summary stayed 200 HIT"
    );
  });
});
