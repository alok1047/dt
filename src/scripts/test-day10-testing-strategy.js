/**
 * Day 10 - Testing Strategy: Unit Tests (3 Edge Cases) & API Route Integration Tests
 * Context: E-Commerce Analytics Panel (Sales Metrics & Conversion Funnel)
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const createApp = require("../app");
const { ValidationError } = require("../errors/AppError");
const {
  calculateSalesMetrics,
  computeConversionFunnel,
  parseAndValidateDateRange,
} = require("../day10-ecommerce/analyticsService");
const { resetEcommerceData } = require("../day10-ecommerce/ecommerceRoutes");

// =============================================================================
// PART 1: UNIT TESTS FOR 3 BUSINESS-RULE EDGE CASES
// =============================================================================
describe("Day 10 Unit Tests - E-Commerce Business-Rule Edge Cases", () => {
  it("EDGE CASE 1 (Refunds, Cancellations & Cents Precision): excludes cancelled orders, deducts refunds, avoids IEEE-754 float drift and NaN AOV", () => {
    // 1. Mixed statuses with fractional cents ($19.99 * 3 = $59.97, which drifts in JS floats: 19.99 * 3 = 59.97000000000001)
    const metrics = calculateSalesMetrics([
      { orderId: "o1", status: "paid", totalCents: 1999 },
      { orderId: "o2", status: "paid", totalCents: 1999 },
      { orderId: "o3", status: "refunded", totalCents: 1999, refundedCents: 1000 }, // Partial $10 refund
      { orderId: "o4", status: "cancelled", totalCents: 25000 }, // Must NOT inflate revenue or AOV
      { orderId: "o5", status: "failed", totalCents: 12000 },
    ]);

    assert.equal(metrics.grossRevenueCents, 5997);
    assert.equal(metrics.refundedCents, 1000);
    assert.equal(metrics.netRevenueCents, 4997);
    assert.equal(metrics.netRevenueFormatted, "$49.97");
    assert.equal(metrics.paidOrderCount, 3);
    assert.equal(metrics.cancelledOrderCount, 2);
    assert.equal(metrics.averageOrderValueCents, 1999);

    // 2. All orders cancelled -> paidOrderCount = 0 -> AOV must be 0, NOT NaN
    const zeroPaidMetrics = calculateSalesMetrics([
      { orderId: "o6", status: "cancelled", totalCents: 5000 },
    ]);
    assert.equal(zeroPaidMetrics.paidOrderCount, 0);
    assert.equal(zeroPaidMetrics.averageOrderValueCents, 0);
    assert.equal(Number.isNaN(zeroPaidMetrics.averageOrderValueCents), false);
  });

  it("EDGE CASE 2 (Funnel Deduplication, Monotonicity & Zero Traffic): prevents >100% conversion from double clicks or orphan purchases", () => {
    const funnel = computeConversionFunnel([
      // Session A double-clicks add_to_cart 3 times -> must count as 1 converting session
      { sessionId: "sA", stage: "page_view", timestamp: "2026-12-01T10:00:00Z" },
      { sessionId: "sA", stage: "add_to_cart", timestamp: "2026-12-01T10:01:00Z" },
      { sessionId: "sA", stage: "add_to_cart", timestamp: "2026-12-01T10:01:05Z" },
      { sessionId: "sA", stage: "add_to_cart", timestamp: "2026-12-01T10:01:10Z" },
      { sessionId: "sA", stage: "checkout_start", timestamp: "2026-12-01T10:02:00Z" },
      { sessionId: "sA", stage: "purchase", timestamp: "2026-12-01T10:03:00Z" },

      // Session B only views page
      { sessionId: "sB", stage: "page_view", timestamp: "2026-12-01T11:00:00Z" },

      // Orphan webhook purchase (no page_view/add_to_cart/checkout_start) -> excluded from funnel ratio
      { sessionId: "sOrphan", stage: "purchase", timestamp: "2026-12-01T12:00:00Z" },
    ]);

    assert.equal(funnel.totalTopOfFunnelSessions, 2);
    assert.equal(funnel.totalPurchases, 1);
    assert.equal(funnel.overallConversionPercent, 50);

    const addToCartStage = funnel.stages.find((s) => s.stage === "add_to_cart");
    assert.equal(addToCartStage.uniqueSessions, 1);
    assert.equal(addToCartStage.stepConversionPercent, 50);

    // Zero-traffic period -> 0% conversion, never NaN or Infinity
    const emptyFunnel = computeConversionFunnel([]);
    assert.equal(emptyFunnel.overallConversionPercent, 0);
    assert.equal(Number.isFinite(emptyFunnel.overallConversionPercent), true);
  });

  it("EDGE CASE 3 (Date-Range Boundary & Inverted Window): includes full UTC end-of-day (23:59:59.999Z) and rejects startDate > endDate", () => {
    const range = parseAndValidateDateRange("2026-12-01", "2026-12-03");
    assert.equal(range.startIso, "2026-12-01T00:00:00.000Z");
    assert.equal(range.endIso, "2026-12-03T23:59:59.999Z");

    // Late-evening order at 22:30 UTC on Dec 3 must fall inside inclusive endMs
    const lateOrderTs = Date.parse("2026-12-03T22:30:00.000Z");
    assert.ok(lateOrderTs >= range.startMs && lateOrderTs <= range.endMs);

    // Inverted range must throw ValidationError (prevents silently returning empty sales charts)
    assert.throws(
      () => parseAndValidateDateRange("2026-12-10", "2026-12-01"),
      (err) => err instanceof ValidationError && err.statusCode === 422
    );
  });
});

// =============================================================================
// PART 2: INTEGRATION TEST FOR EXPRESS ANALYTICS API ROUTE
// =============================================================================
describe("Day 10 Integration Tests - GET /api/v1/ecommerce/analytics/overview", () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp({ silentLogger: true });
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    resetEcommerceData();
  });

  it("returns aggregated sales metrics and conversion funnel across full inclusive date range and channel filter", async () => {
    // 1. All channels from Dec 1 to Dec 3 (includes Dec 3 22:30Z late-evening order, excludes cancelled ord_1004)
    const resAll = await fetch(
      `${baseUrl}/api/v1/ecommerce/analytics/overview?startDate=2026-12-01&endDate=2026-12-03&channel=all`
    );
    assert.equal(resAll.status, 200);
    assert.ok(resAll.headers.get("x-request-id"));

    const bodyAll = await resAll.json();
    assert.equal(bodyAll.success, true);
    // Paid/refunded gross: 1999 + 4500 + 3000 + 2501 = 12000 cents; Refunded: 3000; Net: 9000 ($90.00)
    assert.equal(bodyAll.data.salesMetrics.grossRevenueCents, 12000);
    assert.equal(bodyAll.data.salesMetrics.refundedCents, 3000);
    assert.equal(bodyAll.data.salesMetrics.netRevenueCents, 9000);
    assert.equal(bodyAll.data.salesMetrics.netRevenueFormatted, "$90.00");
    assert.equal(bodyAll.data.salesMetrics.cancelledOrderCount, 1);

    // Funnel: 5 unique page_view sessions (sess_1..5), 4 purchases (sess_4 dropped off after add_to_cart) -> 80%
    assert.equal(bodyAll.data.conversionFunnel.totalTopOfFunnelSessions, 5);
    assert.equal(bodyAll.data.conversionFunnel.totalPurchases, 4);
    assert.equal(bodyAll.data.conversionFunnel.overallConversionPercent, 80);

    // 2. Web channel filter isolates web orders (1999 + 4500 + 2501 = 9000 cents, 0 refunds)
    const resWeb = await fetch(
      `${baseUrl}/api/v1/ecommerce/analytics/overview?startDate=2026-12-01&endDate=2026-12-03&channel=web`
    );
    assert.equal(resWeb.status, 200);
    const bodyWeb = await resWeb.json();
    assert.equal(bodyWeb.data.salesMetrics.netRevenueCents, 9000);
    assert.equal(bodyWeb.data.salesMetrics.refundedOrderCount, 0);
    assert.equal(bodyWeb.data.conversionFunnel.totalTopOfFunnelSessions, 4);
    assert.equal(bodyWeb.data.conversionFunnel.totalPurchases, 3);
    assert.equal(bodyWeb.data.conversionFunnel.overallConversionPercent, 75);
  });

  it("rejects inverted date range and invalid channel via centralized error handler (422)", async () => {
    const invertedRes = await fetch(
      `${baseUrl}/api/v1/ecommerce/analytics/overview?startDate=2026-12-10&endDate=2026-12-01`
    );
    assert.equal(invertedRes.status, 422);
    const invertedBody = await invertedRes.json();
    assert.equal(invertedBody.success, false);
    assert.equal(invertedBody.error.code, "VALIDATION_ERROR");

    const badChannelRes = await fetch(
      `${baseUrl}/api/v1/ecommerce/analytics/overview?channel=carrier_pigeon`
    );
    assert.equal(badChannelRes.status, 422);
    const badChannelBody = await badChannelRes.json();
    assert.equal(badChannelBody.error.code, "VALIDATION_ERROR");
  });
});
