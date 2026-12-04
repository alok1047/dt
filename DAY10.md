# Day 10 – Testing Strategy

## Context: E-Commerce Analytics Panel (Sales Metrics & Conversion Funnel)
Testing strategy and automated suite for an E-commerce Analytics Panel ([analyticsService.js](file:///Users/alokagrahari/Downloads/DT/src/day10-ecommerce/analyticsService.js) and [ecommerceRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day10-ecommerce/ecommerceRoutes.js)), validating revenue calculations, conversion funnel progression, UTC date filtering, and Express API integration.

---

## 1. Unit Tests: 3 Business-Rule Edge Cases ([test-day10-testing-strategy.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day10-testing-strategy.js))

| Edge Case | Test Setup | Key Assertions | Bug Prevented |
| :--- | :--- | :--- | :--- |
| **1. Refunds, Cancellations & Cents Precision** | Mix of `paid` (`$19.99` x 2), partial `refunded` (`$19.99` with `$10.00` refund), `cancelled` (`$250`), `failed` (`$120`); plus an all-cancelled batch. | `grossRevenueCents === 5997`, `refundedCents === 1000`, `netRevenueCents === 4997` (`"$49.97"`), `cancelledOrderCount === 2`, and `averageOrderValueCents === 0` (not `NaN`) when `paidOrderCount === 0`. | Prevents IEEE-754 floating-point penny drift (`19.99 * 3 = 59.97000000000001`), inflated revenue from cancelled orders, and `NaN` crashes in dashboard KPI cards. |
| **2. Funnel Deduplication, Monotonicity & Zero Traffic** | Session `sA` fires `add_to_cart` 3 times; `sB` views page only; `sOrphan` fires `purchase` without prior stages; plus `[]` empty event array. | `totalTopOfFunnelSessions === 2`, `add_to_cart.uniqueSessions === 1`, `overallConversionPercent === 50`, and `[]` yields `0` (finite). | Prevents impossible `>100%` conversion rates from double-clicked cart buttons, skewed ratios from out-of-order orphan webhooks, and `Infinity`/`NaN` during zero-traffic hours. |
| **3. Date-Range Boundary & Inverted Window** | Date-only strings `"2026-12-01"` to `"2026-12-03"` checked against a `22:30:00Z` order on Dec 3; plus inverted `"2026-12-10"` to `"2026-12-01"`. | `endIso === "2026-12-03T23:59:59.999Z"` includes `22:30Z` sales; inverted range throws `ValidationError` (`422`). | Prevents silent off-by-one "missing afternoon/evening sales" bugs and silently empty charts when users submit an inverted date filter. |

---

## 2. Integration Test: Express API Route (`GET /api/v1/ecommerce/analytics/overview`)

- **Setup**: Launches the full Express app (`createApp({ silentLogger: true })`) on an ephemeral loopback port (`127.0.0.1:0`), resetting seeded `ordersStore` and `funnelEventsStore` in `beforeEach` for deterministic test isolation.
- **Assertions**:
  - `GET /api/v1/ecommerce/analytics/overview?startDate=2026-12-01&endDate=2026-12-03&channel=all` returns `200 OK`, `X-Request-ID` header, `grossRevenueCents: 12000`, `netRevenueFormatted: "$90.00"`, `cancelledOrderCount: 1`, and `overallConversionPercent: 80` (`4 / 5` sessions).
  - `channel=web` isolates web revenue (`$90.00`, `0` refunds) and web funnel (`3 / 4 = 75%`).
  - Inverted `startDate > endDate` and invalid `channel=carrier_pigeon` both return `422 VALIDATION_ERROR` via the centralized error handler.
- **Bugs Prevented**: Catches route-wiring regressions, Express 5 read-only `req.query` coercion bugs, middleware ordering mistakes, and inconsistent error response shapes.

---

## 3. Trade-off Note

- **Choice Made**: Pair **fast, deterministic unit tests** on pure analytics functions (`analyticsService.js`) with **in-process HTTP integration tests** over seeded in-memory stores (`ecommerceRoutes.js`).
- **Benefit**: The entire suite executes in **~391 ms** with zero external service flakiness, giving instant feedback on financial rounding, funnel math, and HTTP validation contracts in CI.
- **Trade-off / Cost**: In-memory fixtures do **not** verify database-specific aggregation pipelines, query plans, or disk persistence constraints—those remain delegated to dedicated DB integration tests (such as the Day 3 MongoDB Memory Server test suite).

---

## 4. Test Output & Visual Proof

Run `npm run test:day10` ([test-output-day10.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day10.txt)):
```text
▶ Day 10 Unit Tests - E-Commerce Business-Rule Edge Cases
  ✔ EDGE CASE 1 (Refunds, Cancellations & Cents Precision): excludes cancelled orders, deducts refunds, avoids IEEE-754 float drift and NaN AOV (0.497041ms)
  ✔ EDGE CASE 2 (Funnel Deduplication, Monotonicity & Zero Traffic): prevents >100% conversion from double clicks or orphan purchases (0.188458ms)
  ✔ EDGE CASE 3 (Date-Range Boundary & Inverted Window): includes full UTC end-of-day (23:59:59.999Z) and rejects startDate > endDate (0.982333ms)
✔ Day 10 Unit Tests - E-Commerce Business-Rule Edge Cases (2.278458ms)
▶ Day 10 Integration Tests - GET /api/v1/ecommerce/analytics/overview
  ✔ returns aggregated sales metrics and conversion funnel across full inclusive date range and channel filter (35.74025ms)
  ✔ rejects inverted date range and invalid channel via centralized error handler (422) (3.626041ms)
✔ Day 10 Integration Tests - GET /api/v1/ecommerce/analytics/overview (45.321625ms)
ℹ tests 5 | pass 5 | fail 0
```

- **Screenshot**: [Screenshot 2026-12-04 Day 10 Testing Strategy.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-04%20Day%2010%20Testing%20Strategy.png)
