/**
 * Day 11 - Redis Caching Test Suite & Before/After Benchmark
 * Context: API Monitoring Dashboard (latency, error rate, and alert thresholds)
 *
 * Launches a real ephemeral `redis-server` on localhost when available (falls back
 * to an in-memory Redis-compatible store only if `redis-server` binary is absent).
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const Redis = require("ioredis");

const createApp = require("../app");
const {
  MonitoringStore,
  buildSummaryCacheKey,
} = require("../day11-monitoring/monitoringCacheService");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function hasRedisServerBinary() {
  try {
    execSync("which redis-server", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function createInMemoryRedisFallback() {
  const store = new Map();
  return {
    isFallback: true,
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt && Date.now() >= entry.expiresAt) {
        store.delete(key);
        return null;
      }
      return entry.value;
    },
    async set(key, value, mode, ttlSec) {
      const expiresAt = mode === "EX" && ttlSec ? Date.now() + ttlSec * 1000 : null;
      store.set(key, { value, expiresAt });
      return "OK";
    },
    async ttl(key) {
      const entry = store.get(key);
      if (!entry) return -2;
      if (!entry.expiresAt) return -1;
      const rem = Math.ceil((entry.expiresAt - Date.now()) / 1000);
      return rem > 0 ? rem : -2;
    },
    async del(...keys) {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted++;
      }
      return deleted;
    },
    async flushall() {
      store.clear();
      return "OK";
    },
    async quit() {
      store.clear();
    },
  };
}

async function startEphemeralRedis() {
  if (!hasRedisServerBinary()) {
    return {
      backendName: "In-Memory Redis Fallback",
      redisProc: null,
      client: createInMemoryRedisFallback(),
    };
  }

  const port = await getFreePort();
  const proc = spawn(
    "redis-server",
    ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out starting redis-server")), 5000);
    let out = "";
    proc.stdout.on("data", (chunk) => {
      out += chunk.toString();
      if (out.includes("Ready to accept connections")) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`redis-server exited prematurely with code ${code}`));
    });
  });

  const client = new Redis({ host: "127.0.0.1", port, lazyConnect: false });
  await client.ping();

  return {
    backendName: `Real Redis Server (127.0.0.1:${port})`,
    redisProc: proc,
    client,
  };
}

describe("Day 11 - Redis Caching for API Monitoring Dashboard", () => {
  let redisHandle;
  let monitoringStore;
  let server;
  let baseUrl;
  const reportLines = [];

  before(async () => {
    redisHandle = await startEphemeralRedis();
    monitoringStore = new MonitoringStore({
      redis: redisHandle.client,
      ttlSeconds: 30,
    });
    const app = createApp({ silentLogger: true, monitoringStore });
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    reportLines.push(`Backend: ${redisHandle.backendName}`);
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    await redisHandle.client.quit();
    if (redisHandle.redisProc) {
      redisHandle.redisProc.kill("SIGTERM");
      await new Promise((resolve) => redisHandle.redisProc.on("close", resolve));
    }

    const outPath = path.join(__dirname, "../../test-output-day11.txt");
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf-8");
  });

  beforeEach(async () => {
    monitoringStore.reset();
    await redisHandle.client.flushall();
  });

  it("handles cache MISS -> populates Redis with 30s TTL -> serves subsequent cache HIT without source aggregation", async () => {
    const key = buildSummaryCacheKey("payment-api", "1h");

    // 1. First read -> Cache MISS
    const res1 = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("x-cache"), "MISS");
    assert.equal(res1.headers.get("x-cache-key"), key);
    const body1 = await res1.json();
    assert.equal(body1.status, "healthy");
    assert.equal(monitoringStore.aggregationCalls, 1);

    // Confirm Redis key exists with ~30s TTL
    const rawInRedis = await redisHandle.client.get(key);
    assert.ok(rawInRedis);
    const ttl = await redisHandle.client.ttl(key);
    assert.ok(ttl > 0 && ttl <= 30, `Expected TTL in (0, 30], got ${ttl}`);

    // 2. Second read -> Cache HIT (zero source aggregation calls!)
    const res2 = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get("x-cache"), "HIT");
    const body2 = await res2.json();
    assert.equal(body2.latency_ms.p95, body1.latency_ms.p95);
    assert.equal(monitoringStore.aggregationCalls, 1);

    reportLines.push(
      `[PASS] Cache MISS -> HIT verified | Key: ${key} | TTL: ${ttl}s | Source calls: ${monitoringStore.aggregationCalls}`
    );
  });

  it("invalidates Redis cache immediately when PUT /api/v1/alerts/thresholds changes alert rules", async () => {
    const key = buildSummaryCacheKey("payment-api", "1h");

    // Warm the cache (status = healthy since p95=180 <= threshold 500)
    const warmRes = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    const warmBody = await warmRes.json();
    assert.equal(warmBody.status, "healthy");
    assert.ok(await redisHandle.client.get(key));

    // Lower latency threshold to 150ms -> breaches p95=180ms
    const putRes = await fetch(`${baseUrl}/api/v1/alerts/thresholds`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        service: "payment-api",
        latency_threshold_ms: 150,
        error_rate_threshold_percent: 5,
        enabled: true,
      }),
    });
    assert.equal(putRes.status, 200);
    const putBody = await putRes.json();
    assert.ok(putBody.cacheInvalidation.invalidatedKeys >= 1);

    // Key must be deleted immediately
    assert.equal(await redisHandle.client.get(key), null);

    // Next dashboard read recomputes fresh degraded status (MISS)
    const afterRes = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
    assert.equal(afterRes.headers.get("x-cache"), "MISS");
    const afterBody = await afterRes.json();
    assert.equal(afterBody.status, "degraded");

    reportLines.push(
      `[PASS] Write Invalidation verified | Threshold 500ms -> 150ms | Status flipped: healthy -> degraded`
    );
  });

  it("expires cached entry automatically after TTL elapses", async () => {
    const shortTtlStore = new MonitoringStore({ redis: redisHandle.client, ttlSeconds: 1 });
    const shortApp = createApp({ silentLogger: true, monitoringStore: shortTtlStore });
    const shortSrv = await new Promise((resolve) => {
      const s = shortApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const shortUrl = `http://127.0.0.1:${shortSrv.address().port}`;

    try {
      const r1 = await fetch(`${shortUrl}/api/v1/monitoring/summary?service=payment-api&window=15m`);
      assert.equal(r1.headers.get("x-cache"), "MISS");

      const r2 = await fetch(`${shortUrl}/api/v1/monitoring/summary?service=payment-api&window=15m`);
      assert.equal(r2.headers.get("x-cache"), "HIT");

      await new Promise((r) => setTimeout(r, 1150));

      const r3 = await fetch(`${shortUrl}/api/v1/monitoring/summary?service=payment-api&window=15m`);
      assert.equal(r3.headers.get("x-cache"), "MISS");
      assert.equal(shortTtlStore.aggregationCalls, 2);

      reportLines.push("[PASS] TTL Expiration verified (1s TTL expired -> recomputed on MISS)");
    } finally {
      shortSrv.closeAllConnections?.();
      await new Promise((resolve) => shortSrv.close(resolve));
    }
  });

  it("degrades gracefully (fail-open BYPASS) when Redis is unreachable", async () => {
    const brokenRedis = {
      get: async () => {
        throw new Error("ECONNREFUSED");
      },
      set: async () => {
        throw new Error("ECONNREFUSED");
      },
      ttl: async () => -2,
    };
    const degradedStore = new MonitoringStore({ redis: brokenRedis, ttlSeconds: 30 });
    const degradedApp = createApp({ silentLogger: true, monitoringStore: degradedStore });
    const degradedSrv = await new Promise((resolve) => {
      const s = degradedApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const degradedUrl = `http://127.0.0.1:${degradedSrv.address().port}`;

    try {
      const res = await fetch(`${degradedUrl}/api/v1/monitoring/summary`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-cache"), "BYPASS");
      const body = await res.json();
      assert.equal(body.status, "healthy");
      assert.equal(degradedStore.aggregationCalls, 1);

      reportLines.push("[PASS] Fail-Open Graceful Degradation verified (X-Cache: BYPASS, HTTP 200)");
    } finally {
      degradedSrv.closeAllConnections?.();
      await new Promise((resolve) => degradedSrv.close(resolve));
    }
  });

  it("measures before/after source DB calls and response latency across 50 dashboard reads", async () => {
    const N = 50;

    // BEFORE: Uncached (Redis disabled -> every request triggers source aggregation)
    const uncachedStore = new MonitoringStore({ redis: null });
    const uncachedApp = createApp({ silentLogger: true, monitoringStore: uncachedStore });
    const uncachedSrv = await new Promise((resolve) => {
      const s = uncachedApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    const uncachedUrl = `http://127.0.0.1:${uncachedSrv.address().port}`;

    let beforeMs;
    try {
      const t0 = performance.now();
      for (let i = 0; i < N; i++) {
        const res = await fetch(`${uncachedUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("x-cache"), "BYPASS");
      }
      beforeMs = performance.now() - t0;
      assert.equal(uncachedStore.aggregationCalls, N);
    } finally {
      uncachedSrv.closeAllConnections?.();
      await new Promise((resolve) => uncachedSrv.close(resolve));
    }

    // AFTER: Redis Cached (1 MISS + 49 HITs)
    const t1 = performance.now();
    for (let i = 0; i < N; i++) {
      const res = await fetch(`${baseUrl}/api/v1/monitoring/summary?service=payment-api&window=1h`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-cache"), i === 0 ? "MISS" : "HIT");
    }
    const afterMs = performance.now() - t1;
    assert.equal(monitoringStore.aggregationCalls, 1);

    const callReductionPct = (((N - 1) / N) * 100).toFixed(1);
    const benchmarkLine = `Benchmark (${N} reads): Before=${beforeMs.toFixed(2)}ms (${N} DB calls) | After=${afterMs.toFixed(2)}ms (1 DB call, ${callReductionPct}% reduction)`;
    reportLines.push(`[BENCHMARK] ${benchmarkLine}`);
    console.log(`  ℹ ${benchmarkLine}`);
  });
});
