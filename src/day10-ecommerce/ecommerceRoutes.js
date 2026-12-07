const express = require("express");
const { z } = require("zod");
const validate = require("../middlewares/validate");
const {
  parseAndValidateDateRange,
  calculateSalesMetrics,
  computeConversionFunnel,
} = require("./analyticsService");

const router = express.Router();

// Seeded e-commerce dataset for integration tests & analytics prototype
const DEFAULT_ORDERS = [
  {
    orderId: "ord_1001",
    channel: "web",
    status: "paid",
    totalCents: 1999,
    createdAt: "2026-12-01T10:15:00.000Z",
  },
  {
    orderId: "ord_1002",
    channel: "web",
    status: "paid",
    totalCents: 4500,
    createdAt: "2026-12-02T14:20:00.000Z",
  },
  {
    orderId: "ord_1003",
    channel: "mobile",
    status: "refunded",
    totalCents: 3000,
    refundedCents: 3000,
    createdAt: "2026-12-02T16:45:00.000Z",
  },
  {
    orderId: "ord_1004",
    channel: "web",
    status: "cancelled",
    totalCents: 9900,
    createdAt: "2026-12-03T11:00:00.000Z",
  },
  {
    orderId: "ord_1005",
    channel: "web",
    status: "paid",
    totalCents: 2501,
    createdAt: "2026-12-03T22:30:00.000Z", // Late-evening UTC order on Dec 3
  },
];

const DEFAULT_FUNNEL_EVENTS = [
  { sessionId: "sess_1", channel: "web", stage: "page_view", timestamp: "2026-12-01T10:00:00.000Z" },
  { sessionId: "sess_1", channel: "web", stage: "add_to_cart", timestamp: "2026-12-01T10:05:00.000Z" },
  { sessionId: "sess_1", channel: "web", stage: "checkout_start", timestamp: "2026-12-01T10:10:00.000Z" },
  { sessionId: "sess_1", channel: "web", stage: "purchase", timestamp: "2026-12-01T10:15:00.000Z" },

  { sessionId: "sess_2", channel: "web", stage: "page_view", timestamp: "2026-12-02T14:00:00.000Z" },
  { sessionId: "sess_2", channel: "web", stage: "add_to_cart", timestamp: "2026-12-02T14:05:00.000Z" },
  { sessionId: "sess_2", channel: "web", stage: "add_to_cart", timestamp: "2026-12-02T14:06:00.000Z" }, // Duplicate click
  { sessionId: "sess_2", channel: "web", stage: "checkout_start", timestamp: "2026-12-02T14:12:00.000Z" },
  { sessionId: "sess_2", channel: "web", stage: "purchase", timestamp: "2026-12-02T14:20:00.000Z" },

  { sessionId: "sess_3", channel: "mobile", stage: "page_view", timestamp: "2026-12-02T16:30:00.000Z" },
  { sessionId: "sess_3", channel: "mobile", stage: "add_to_cart", timestamp: "2026-12-02T16:35:00.000Z" },
  { sessionId: "sess_3", channel: "mobile", stage: "checkout_start", timestamp: "2026-12-02T16:40:00.000Z" },
  { sessionId: "sess_3", channel: "mobile", stage: "purchase", timestamp: "2026-12-02T16:45:00.000Z" },

  { sessionId: "sess_4", channel: "web", stage: "page_view", timestamp: "2026-12-03T10:00:00.000Z" },
  { sessionId: "sess_4", channel: "web", stage: "add_to_cart", timestamp: "2026-12-03T10:05:00.000Z" },

  { sessionId: "sess_5", channel: "web", stage: "page_view", timestamp: "2026-12-03T22:00:00.000Z" },
  { sessionId: "sess_5", channel: "web", stage: "add_to_cart", timestamp: "2026-12-03T22:10:00.000Z" },
  { sessionId: "sess_5", channel: "web", stage: "checkout_start", timestamp: "2026-12-03T22:20:00.000Z" },
  { sessionId: "sess_5", channel: "web", stage: "purchase", timestamp: "2026-12-03T22:30:00.000Z" },
];

let ordersStore = [...DEFAULT_ORDERS];
let funnelEventsStore = [...DEFAULT_FUNNEL_EVENTS];

function resetEcommerceData(customOrders = DEFAULT_ORDERS, customEvents = DEFAULT_FUNNEL_EVENTS) {
  ordersStore = [...customOrders];
  funnelEventsStore = [...customEvents];
}

const overviewQuerySchema = z.object({
  startDate: z.string().trim().default("2026-12-01"),
  endDate: z.string().trim().default("2026-12-03"),
  channel: z.enum(["all", "web", "mobile"]).default("all"),
});

/**
 * GET /api/v1/ecommerce/analytics/overview
 * Returns sales metrics + conversion funnel filtered by UTC date range and channel.
 */
router.get(
  "/analytics/overview",
  validate({ query: overviewQuerySchema }),
  (req, res, next) => {
    try {
      const { startDate, endDate, channel } = overviewQuerySchema.parse(req.query);
      const { startMs, endMs, startIso, endIso } = parseAndValidateDateRange(startDate, endDate);

      const filteredOrders = ordersStore.filter((order) => {
        const ts = Date.parse(order.createdAt);
        const inDate = ts >= startMs && ts <= endMs;
        const inChannel = channel === "all" || order.channel === channel;
        return inDate && inChannel;
      });

      const filteredEvents = funnelEventsStore.filter((ev) => {
        const ts = Date.parse(ev.timestamp);
        const inDate = ts >= startMs && ts <= endMs;
        const inChannel = channel === "all" || ev.channel === channel;
        return inDate && inChannel;
      });

      res.json({
        success: true,
        data: {
          filters: { startDate: startIso, endDate: endIso, channel },
          salesMetrics: calculateSalesMetrics(filteredOrders),
          conversionFunnel: computeConversionFunnel(filteredEvents),
        },
        meta: { requestId: req.id },
      });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = {
  ecommerceRouter: router,
  resetEcommerceData,
  DEFAULT_ORDERS,
  DEFAULT_FUNNEL_EVENTS,
};
