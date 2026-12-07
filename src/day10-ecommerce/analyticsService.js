const { ValidationError } = require("../errors/AppError");

const FUNNEL_STAGES = ["page_view", "add_to_cart", "checkout_start", "purchase"];

/**
 * Parses a date-only string ("YYYY-MM-DD") or ISO timestamp into inclusive UTC start/end bounds.
 * Throws ValidationError if start > end or either date is invalid.
 *
 * @param {string} startDateInput
 * @param {string} endDateInput
 * @returns {{ startMs: number, endMs: number, startIso: string, endIso: string }}
 */
function parseAndValidateDateRange(startDateInput, endDateInput) {
  const isDateOnly = (val) => /^\d{4}-\d{2}-\d{2}$/.test(val);

  const startStr = isDateOnly(startDateInput)
    ? `${startDateInput}T00:00:00.000Z`
    : startDateInput;
  const endStr = isDateOnly(endDateInput)
    ? `${endDateInput}T23:59:59.999Z`
    : endDateInput;

  const startMs = Date.parse(startStr);
  const endMs = Date.parse(endStr);

  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    throw new ValidationError("Invalid analytics date range parameters", [
      {
        location: "query",
        field: "dateRange",
        message: "startDate and endDate must be valid ISO dates (e.g. 2026-12-01)",
      },
    ]);
  }

  if (startMs > endMs) {
    throw new ValidationError("Invalid analytics date range: startDate cannot be after endDate", [
      {
        location: "query",
        field: "startDate",
        message: `startDate (${startDateInput}) must be on or before endDate (${endDateInput})`,
      },
    ]);
  }

  return {
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

/**
 * Computes e-commerce sales metrics using integer cents to avoid IEEE-754 floating-point drift.
 * Business Rules:
 * - Excludes 'cancelled' and 'failed' orders from gross revenue and AOV denominator.
 * - Deducts refunded amounts from gross revenue to compute netRevenueCents.
 * - Returns averageOrderValueCents: 0 when paidOrderCount === 0 (no NaN).
 *
 * @param {Array<Object>} orders
 * @returns {Object} Sales metrics summary in integer cents and formatted dollars.
 */
function calculateSalesMetrics(orders) {
  let grossRevenueCents = 0;
  let refundedCents = 0;
  let paidOrderCount = 0;
  let refundedOrderCount = 0;
  let cancelledOrderCount = 0;

  for (const order of orders) {
    if (order.status === "cancelled" || order.status === "failed") {
      cancelledOrderCount++;
      continue;
    }

    if (order.status === "paid" || order.status === "refunded") {
      const amountCents = Math.round(order.totalCents || 0);
      grossRevenueCents += amountCents;
      paidOrderCount++;

      if (order.status === "refunded") {
        const refund = Math.min(Math.round(order.refundedCents ?? amountCents), amountCents);
        refundedCents += refund;
        refundedOrderCount++;
      }
    }
  }

  const netRevenueCents = Math.max(0, grossRevenueCents - refundedCents);
  const averageOrderValueCents =
    paidOrderCount > 0 ? Math.round(grossRevenueCents / paidOrderCount) : 0;

  return {
    grossRevenueCents,
    refundedCents,
    netRevenueCents,
    paidOrderCount,
    refundedOrderCount,
    cancelledOrderCount,
    averageOrderValueCents,
    netRevenueFormatted: `$${(netRevenueCents / 100).toFixed(2)}`,
    averageOrderValueFormatted: `$${(averageOrderValueCents / 100).toFixed(2)}`,
  };
}

/**
 * Computes conversion funnel metrics with strict session deduplication and stage monotonicity.
 * Business Rules:
 * - Multiple clicks by the same sessionId at a single stage count once.
 * - Downstream stages only count sessions that completed all preceding funnel stages
 *   (prevents >100% conversion rates from orphan checkout/purchase webhooks).
 * - Guards against 0 page_view sessions (returns 0% rather than NaN/Infinity).
 *
 * @param {Array<{ sessionId: string, stage: string, timestamp: string }>} events
 * @returns {Object} Funnel stages, step conversion rates, and overall conversion rate.
 */
function computeConversionFunnel(events) {
  const stageSessions = new Map(FUNNEL_STAGES.map((stage) => [stage, new Set()]));

  // Sort chronologically so funnel progression is evaluated in event order
  const orderedEvents = [...events].sort(
    (a, b) => Date.parse(a.timestamp || 0) - Date.parse(b.timestamp || 0)
  );

  for (const ev of orderedEvents) {
    const stageIdx = FUNNEL_STAGES.indexOf(ev.stage);
    if (stageIdx === -1 || !ev.sessionId) continue;

    // Enforce funnel monotonicity: session must have entered the immediate prior stage
    if (stageIdx > 0) {
      const prevStage = FUNNEL_STAGES[stageIdx - 1];
      if (!stageSessions.get(prevStage).has(ev.sessionId)) {
        continue;
      }
    }

    stageSessions.get(ev.stage).add(ev.sessionId);
  }

  const topCount = stageSessions.get(FUNNEL_STAGES[0]).size;
  const stages = FUNNEL_STAGES.map((stage, idx) => {
    const count = stageSessions.get(stage).size;
    const prevCount = idx === 0 ? count : stageSessions.get(FUNNEL_STAGES[idx - 1]).size;
    const stepConversionPercent =
      idx === 0
        ? topCount > 0
          ? 100
          : 0
        : prevCount > 0
          ? Number(((count / prevCount) * 100).toFixed(2))
          : 0;

    return {
      stage,
      uniqueSessions: count,
      stepConversionPercent,
      dropOffCount: idx === 0 ? 0 : Math.max(0, prevCount - count),
    };
  });

  const purchaseCount = stageSessions.get("purchase").size;
  const overallConversionPercent =
    topCount > 0 ? Number(((purchaseCount / topCount) * 100).toFixed(2)) : 0;

  return {
    totalTopOfFunnelSessions: topCount,
    totalPurchases: purchaseCount,
    overallConversionPercent,
    stages,
  };
}

module.exports = {
  FUNNEL_STAGES,
  parseAndValidateDateRange,
  calculateSalesMetrics,
  computeConversionFunnel,
};
