const { AppError } = require("../errors/AppError");

const DEFAULT_ALLOWED_ORIGINS = [
  "https://app.metro.transit",
  "https://operator.metro.transit",
  "http://localhost:3000",
  "http://127.0.0.1:5173",
];

/**
 * CORS Middleware for Public Transport Companion & Multi-Context APIs
 *
 * - Enforces an explicit Origin allowlist (never blindly reflects arbitrary origins)
 * - Handles browser preflight OPTIONS requests with 204 No Content
 * - Exposes X-Request-ID for client-side error correlation
 * - Rejects preflight requests from untrusted origins with 403 CORS_ORIGIN_DENIED
 */
function createCorsMiddleware(options = {}) {
  const envOrigins = process.env.CORS_ALLOWED_ORIGINS
    ? process.env.CORS_ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)
    : [];

  const allowedOrigins = new Set(
    options.allowedOrigins || (envOrigins.length > 0 ? envOrigins : DEFAULT_ALLOWED_ORIGINS)
  );

  return function corsMiddleware(req, res, next) {
    const origin = req.headers.origin;

    // Non-browser / same-origin requests without an Origin header pass through
    if (!origin) {
      return next();
    }

    res.setHeader("Vary", "Origin");

    if (!allowedOrigins.has(origin)) {
      if (req.method === "OPTIONS") {
        return next(
          new AppError(
            `CORS preflight rejected: Origin '${origin}' is not on the Transit API allowlist.`,
            403,
            "CORS_ORIGIN_DENIED",
            { origin }
          )
        );
      }
      // For simple/direct requests from a disallowed origin, omit Access-Control-Allow-Origin
      // so browsers block JavaScript from reading the response.
      return next();
    }

    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Request-ID"
    );
    res.setHeader("Access-Control-Expose-Headers", "X-Request-ID");
    res.setHeader("Access-Control-Max-Age", "600");

    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }

    return next();
  };
}

module.exports = {
  createCorsMiddleware,
  DEFAULT_ALLOWED_ORIGINS,
};
