# Day 15 – System Design Fundamentals

## Context: API Monitoring Dashboard (Latency, Error Rate & Alert Thresholds)
Component-level system design, bottleneck analysis, failure boundaries, horizontal scaling option, and working queue/backpressure prototype ([telemetryIngestionQueue.js](file:///Users/alokagrahari/Downloads/DT/src/day15-system-design/telemetryIngestionQueue.js), [monitoringRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day11-monitoring/monitoringRoutes.js), and [monitoringCacheService.js](file:///Users/alokagrahari/Downloads/DT/src/day11-monitoring/monitoringCacheService.js)).

---

## 1. Component-Level Architecture Diagram

```mermaid
flowchart LR
    Agents["Monitored API Agents\n(payment-api, auth-api)"] -->|POST /api/v1/monitoring/ingest| LB["L7 Load Balancer"]
    Dashboard["Ops Dashboard UI"] -->|GET /summary, /metrics\nPUT /alerts/thresholds| LB

    LB --> API["Stateless Express 5 API Nodes\n(Zod Validation + Request-ID)"]

    API -->|Read-heavy /summary| Cache[("Redis Cache\nmonitoring:summary:v1:*\nTTL 30s")]
    API -->|202 Accepted\nBackpressure cap| Queue[["Bounded Ingest Queue\n(Partitioned by service_id)\nProduction: Kafka / Redis Streams"]]

    Queue -->|Batch Flush| Worker["Batch & Alert Worker\n(Evaluates latency & error thresholds)"]
    Worker -->|Bulk Write| DB[("Sharded MongoDB\nservices + metric_snapshots\nShard Key: {service_id, timestamp}")]
    Worker -->|DEL summary keys\non threshold breach| Cache
    Worker -->|On DB Failure| DLQ[("Dead-Letter Queue\n(Retry / Replay)")]

    API -.->|Cache MISS / BYPASS| DB
    API -->|PUT /alerts/thresholds\nDEL cache keys| DB
```

---

## 2. Component Choices & Justifications

| Component | Concrete Implementation / Choice | Justification for API Monitoring Context |
| :--- | :--- | :--- |
| **API Tier** | Stateless Express 5 nodes behind an L7 Load Balancer (`/summary`, `/metrics`, `/ingest`, `/alerts/thresholds`). | Stateless handlers allow horizontal auto-scaling during incident storms when multiple engineers open the dashboard simultaneously. |
| **DB Tier** | MongoDB `services` (embedded `alert_thresholds`) + `metric_snapshots` with ESR compound index `{ service_id: 1, window: 1, timestamp: -1 }` and alert index `{ service_id: 1, "latency_ms.p95": -1, timestamp: -1 }` (Day 3). | Embedded thresholds give single-read SLA checks; referenced time-series snapshots avoid the 16MB document limit and eliminate in-memory sorts on dashboard queries. |
| **Cache (Justified)** | Redis Cache-Aside on `GET /api/v1/monitoring/summary` (`EX 30`) with `DEL` invalidation on threshold updates (Day 11). | Read-to-write fan-out is asymmetric: dozens of browsers poll `/summary` every 5–10s. Caching cuts redundant p95 percentile sorts by ~98%. |
| **Queue (Justified)** | Bounded Async Ingest Queue (`TelemetryIngestQueue`, partitioned by `service_id`, backed by Kafka/Redis Streams in production). | Decouples high-velocity metric ingestion (`202 Accepted`) from slower MongoDB compound-index writes and alert threshold evaluation. |

---

## 3. Bottleneck, Failure Boundaries & Scaling Option

### Primary Bottleneck
- **MongoDB Write Amplification & Tail-Percentile (`p95`) Aggregation Contention**:
  Every incoming `metric_snapshots` document updates multiple B-tree compound indexes. Simultaneously, uncached `/summary` queries scan and sort recent windows to compute `p95`. Under a traffic spike or cascading microservice outage, synchronous writes compete directly with dashboard reads for WiredTiger cache and write locks.

### Failure Boundaries (Graceful Degradation)
1. **Ingestion Backpressure Boundary (`503 INGEST_QUEUE_FULL` + `Retry-After: 5`)**:
   `TelemetryIngestQueue` enforces `maxQueueDepth`. If the DB stalls, the queue absorbs short bursts and then sheds excess telemetry cleanly rather than exhausting RAM and crashing the API nodes.
2. **DB Outage / Worker Isolation Boundary (`Dead-Letter Queue` + Cached Reads)**:
   When `simulateDbFailure = true`, failed batches are isolated into `deadLetterQueue` for later replay while `GET /api/v1/monitoring/summary` keeps serving `200 OK` from Redis (`X-Cache: HIT`).
3. **Cache Fail-Open Boundary (`X-Cache: BYPASS`)**:
   If Redis becomes unreachable, the API transparently falls back to direct source aggregation (`200 OK`).

### Scaling Option
- **Horizontal Sharding by `service_id` (Paired with Partitioned Queue Consumers & MongoDB Read Replicas)**:
  Every query (`summary`, `metrics`, `alerts`) and every ingested snapshot is scoped to a single `service`. Hashing/sharding both queue partitions (`shardId = hash(service) % shardCount`) and MongoDB (`{ service_id: 1, timestamp: 1 }`) scales write IOPS and WiredTiger index RAM linearly as monitored services grow from 10 to 10,000+.

---

## 4. Trade-off Note

- **Choice**: Asynchronous bounded queue ingestion (`202 Accepted`) + Redis summary caching (`30s` TTL) + sharding by `service_id`.
- **Trade-off**: Trades **strict read-after-write immediacy** (a newly ingested metric waits for the batch worker flush + cache invalidation/TTL) and **added operational complexity** (maintaining Redis + queue workers + DLQ replay) in exchange for protecting database stability, predictable sub-millisecond ingestion latency, and surviving traffic spikes without cascading failures.

---

## 5. Verification Output

Run `npm run test:day15` ([test-day15-system-design.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day15-system-design.js), output in [test-output-day15.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day15.txt)):
```text
[PASS] Async Ingest & Sharding: 202 Accepted | payment-api pinned to shard=3 | queueDepth=2
[PASS] Batch Worker & Alerts: drained 60 spikes -> p95=850ms > 500ms -> status=degraded
[PASS] Failure Boundary (Backpressure): 6th burst request shed with 503 INGEST_QUEUE_FULL + Retry-After: 5
[PASS] Failure Boundary (DB Outage Isolation): failed batch moved to DLQ (dlqCount=1) while cached GET /summary stayed 200 HIT
```

- **Visual Proof**: [Screenshot 2026-12-10 Day 15 System Design.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-10%20Day%2015%20System%20Design.png)
