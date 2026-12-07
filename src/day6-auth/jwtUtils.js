const crypto = require("crypto");
const jwt = require("jsonwebtoken");

/**
 * JWT Token Utilities
 *
 * Secret Handling Rule (CWE-798 Prevention):
 * - In production, `process.env.JWT_SECRET` MUST be set; otherwise fail-fast.
 * - In non-production dev/test environments without `JWT_SECRET`, generate a
 *   process-ephemeral 256-bit random secret instead of committing a static secret.
 */
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString("hex");

function getJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
    return process.env.JWT_SECRET.trim();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "FATAL: JWT_SECRET environment variable is required in production and must be at least 16 characters."
    );
  }
  return EPHEMERAL_DEV_SECRET;
}

const DEFAULT_EXPIRY = "15m"; // 15-minute short-lived access token

/**
 * Generates signed JWT Access Token with user claims.
 * @param {Object} user
 * @param {string|number} [expiresIn]
 * @returns {string} Signed JWT
 */
function generateAccessToken(user, expiresIn = DEFAULT_EXPIRY) {
  const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    name: user.name,
  };

  return jwt.sign(payload, getJwtSecret(), {
    expiresIn,
    issuer: "public-transport-companion-auth",
    audience: "public-transport-companion-api",
  });
}

/**
 * Verifies JWT token and decodes claims.
 * @param {string} token
 * @returns {Object} Decoded payload
 */
function verifyAccessToken(token) {
  return jwt.verify(token, getJwtSecret(), {
    issuer: "public-transport-companion-auth",
    audience: "public-transport-companion-api",
  });
}

module.exports = {
  getJwtSecret,
  DEFAULT_EXPIRY,
  generateAccessToken,
  verifyAccessToken,
};
