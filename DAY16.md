# Day 16 – Queue & Background Jobs

## Context: Fitness Coaching App (Workout Plans & Progress Analytics)
Asynchronous job system for **Weekly Athlete Progress Report & ACWR (Acute-to-Chronic Workload Ratio) Export** (`fitness.weekly_report.generate`), implemented in [fitnessReportQueue.js](file:///Users/alokagrahari/Downloads/DT/src/day16-jobs/fitnessReportQueue.js) and [fitnessJobRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day16-jobs/fitnessJobRoutes.js).

---

## 1. Asynchronous Job Design

### Why Asynchronous?
Computing multi-week progressive overload totals, 28-day Acute-to-Chronic Workload Ratios (`acwrRatio`), readiness classification (`optimal_progressive_overload` vs `high_fatigue_deload_recommended`), and CSV exports across hundreds of workout logs is too heavy for a synchronous HTTP request and vulnerable to transient export timeouts.

### Job Payload Definition
```json
{
  "jobId": "job_9334563a",
  "jobType": "fitness.weekly_report.generate",
  "idempotencyKey": "client_alex_99:2026-12-07:csv",
  "payload": {
    "clientId": "client_alex_99",
    "coachId": "coach_sarah_01",
    "weekStart": "2026-12-07",
    "format": "csv"
  },
  "attempt": 0,
  "maxAttempts": 3,
  "status": "queued"
}
```

### Retries & Exponential Backoff
- Transient failures (e.g., `ETIMEDOUT` writing export artifact) retry up to `maxAttempts = 3` using **exponential backoff + jitter**:
  `delayMs = min(baseBackoffMs * 2^(attempt - 1), maxBackoffMs) + jitter`.
- Non-retryable domain/validation errors (`err.retryable === false`, e.g., `PERMANENT_CLIENT_ARCHIVED`) skip retries and move immediately to `dead_letter`.

### Dead-Letter Handling (DLQ)
- Jobs exhausting `maxAttempts` (or hitting a permanent error) move to `dlq` (`status: "dead_letter"`), retaining `lastError` and `attemptsHistory`.
- Coaches/admins can inspect failed jobs via `GET /api/v1/fitness/jobs/dlq` and replay them cleanly once the outage clears via `POST /api/v1/fitness/jobs/:jobId/replay`.

### Idempotency (Two Layers)
1. **Enqueue-Level**: `POST /api/v1/fitness/reports/weekly` keys by `Idempotency-Key` header (or composite `<clientId>:<weekStart>:<format>`). Duplicate taps return `200 OK` with `idempotentReplay: true` and the existing `jobId`.
2. **Execution-Level**: Worker stores generated reports in `reportsByKey` keyed by `idempotencyKey`, ensuring retries never generate duplicate report artifacts.

### What the User Sees While Processing
`POST /api/v1/fitness/reports/weekly` returns **`202 Accepted`** with `Location: /api/v1/fitness/jobs/<jobId>`. The UI polls `GET /api/v1/fitness/jobs/:jobId` and renders clear stage feedback:
- `queued` (`0%`): *"Waiting / Queued for weekly progress calculation..."*
- `processing` (`50%`): *"Computing progressive overload & ACWR readiness (attempt 1/3)..."*
- `retrying` (`35%`): *"Transient error (ETIMEDOUT); retrying attempt 2/3..."* + `nextRetryAt`
- `completed` (`100%`): *"Weekly progress report ready."* + `result` (`metrics` + `csvContent`)
- `dead_letter` (`100%`): *"Report generation failed after 3 attempt(s) and moved to Dead-Letter Queue."*

---

## 2. Compact Implementation Note & Demonstrated Edge Case

- **Edge Case Demonstrated**: **Poison-Pill Permanent Failure vs. Exhausted Transient Retries + DLQ Replay**
  - When a transient `ETIMEDOUT` occurs 5 times (`> maxAttempts = 3`), the job transitions to `dead_letter`, stays inspectable in `/jobs/dlq`, and succeeds cleanly when replayed after recovery.
  - Conversely, when an archived-client poison-pill error occurs (`PERMANENT_CLIENT_ARCHIVED`, `retryable: false`), the worker **short-circuits at attempt 1** straight into `dlq` instead of wasting retry capacity on backoff loops.

---

## 3. Verification Output

Run `npm run test:day16` ([test-day16-jobs.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day16-jobs.js), output in [test-output-day16.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day16.txt)):
```text
[PASS] Async Enqueue & UI Polling: 202 queued -> 100% completed | 2 sessions, 6400 kg volume, CSV ready
[PASS] Idempotency: duplicate POST returned same jobId=job_9334563a (idempotentReplay=true, execs=1)
[PASS] Retries & Backoff: recovered on attempt 3/3 after 2 transient ETIMEDOUT errors
[PASS] Edge Case (DLQ & Poison Pill): exhausted job -> DLQ -> replayed to completed; permanent error short-circuited at attempt 1
```

- **Visual Proof**: [Screenshot 2026-12-11 Day 16 Queue Background Jobs.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-11%20Day%2016%20Queue%20Background%20Jobs.png)
