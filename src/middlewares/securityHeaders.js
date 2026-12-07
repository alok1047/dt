/**
 * Security Headers Middleware
 * Prevents MIME-type sniffing, clickjacking, and referrer leakage.
 */
function securityHeadersMiddleware(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  next();
}

module.exports = securityHeadersMiddleware;
