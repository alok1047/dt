/**
 * Day 12 - Security Review & Hardening Verification Suite
 * Context: Movie Discovery App (Filters, Watchlists, and Recommendation Ranking)
 *
 * Verifies:
 * 1. Injection Prevention: blocks NoSQL operator objects (?genre[$ne]=Sci-Fi), ReDoS payloads,
 *    and reflected XSS payloads in movieId (<script>alert(1)</script>)
 * 2. Broken Access Control (BOLA / IDOR) Prevention: blocks unauthenticated access (401)
 *    and cross-user watchlist reads/mutations (403 FORBIDDEN_OWNERSHIP)
 * 3. Secrets Handling: production fail-fast when JWT_SECRET is missing (no static prod secret)
 * 4. Sensitive-Data Exposure & Security Headers: removes X-Powered-By, enforces nosniff / DENY,
 *    and omits stack traces outside development
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const createApp = require("../app");
const { SEED_PASSWORD } = require("../day6-auth/users");
const { resetMovieWatchlist } = require("../day8-movies/movieRoutes");

describe("Day 12 - Security Review & Hardening (Movie Discovery App)", () => {
  let server;
  let baseUrl;
  let aliceToken;
  const reportLines = [];

  before(async () => {
    const app = createApp({ silentLogger: true });
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Obtain valid JWT for usr_alice
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alice@commuter.transit",
        password: SEED_PASSWORD,
      }),
    });
    const loginJson = await loginRes.json();
    aliceToken = loginJson.data.token;
  });

  after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    const outPath = path.join(__dirname, "../../test-output-day12.txt");
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf-8");
  });

  beforeEach(() => {
    resetMovieWatchlist();
  });

  it("INJECTION DEFENSE: blocks NoSQL operator injection, ReDoS query strings, and XSS movieId reflection", async () => {
    // 1. NoSQL operator injection attempt (?genre[$ne]=Sci-Fi)
    const opRes = await fetch(
      `${baseUrl}/api/v1/movies/recommendations?genre[$ne]=Sci-Fi`
    );
    assert.equal(opRes.status, 422);
    const opBody = await opRes.json();
    assert.equal(opBody.error.code, "VALIDATION_ERROR");

    // 2. ReDoS / unsafe regex payload in `q`
    const redosRes = await fetch(
      `${baseUrl}/api/v1/movies/recommendations?q=${encodeURIComponent("(a+)+$")}`
    );
    assert.equal(redosRes.status, 422);
    const redosBody = await redosRes.json();
    assert.equal(redosBody.error.code, "VALIDATION_ERROR");

    // 3. Valid sanitized search `q=Horizon` works cleanly
    const cleanRes = await fetch(
      `${baseUrl}/api/v1/movies/recommendations?q=Horizon`
    );
    assert.equal(cleanRes.status, 200);
    const cleanBody = await cleanRes.json();
    assert.equal(cleanBody.data.totalMatches, 1);
    assert.equal(cleanBody.data.recommendations[0].title, "Interstellar Horizon");

    // 4. Reflected XSS / injection string in watchlist movieId is blocked by strict regex
    const xssRes = await fetch(`${baseUrl}/api/v1/movies/users/usr_alice/watchlist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ movieId: "<script>alert(1)</script>" }),
    });
    assert.equal(xssRes.status, 422);
    const xssBody = await xssRes.json();
    assert.equal(xssBody.error.code, "VALIDATION_ERROR");

    // 5. NoSQL operator object in JSON body ({ movieId: { $ne: null } }) -> blocked with 422
    const bodyOpRes = await fetch(`${baseUrl}/api/v1/movies/users/usr_alice/watchlist`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ movieId: { $ne: null } }),
    });
    assert.equal(bodyOpRes.status, 422);

    reportLines.push(
      "[PASS] Injection Defense: NoSQL operator (?genre[$ne], {$ne}), ReDoS (a+)+$, and XSS movieId blocked with 422"
    );
  });

  it("ACCESS CONTROL (BOLA / IDOR): enforces JWT auth (401) and user ownership (403) on watchlists", async () => {
    // 1. Unauthenticated read -> 401 TOKEN_REQUIRED
    const noAuthRes = await fetch(`${baseUrl}/api/v1/movies/users/usr_alice/watchlist`);
    assert.equal(noAuthRes.status, 401);
    const noAuthBody = await noAuthRes.json();
    assert.equal(noAuthBody.error.code, "TOKEN_REQUIRED");

    // 2. Alice reads her OWN watchlist -> 200 OK
    const ownRes = await fetch(`${baseUrl}/api/v1/movies/users/usr_alice/watchlist`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    assert.equal(ownRes.status, 200);
    const ownBody = await ownRes.json();
    assert.equal(ownBody.data.userId, "usr_alice");
    assert.equal(ownBody.data.count, 2);

    // 3. Alice attempts IDOR to read Bob's watchlist -> 403 FORBIDDEN_OWNERSHIP
    const idorReadRes = await fetch(`${baseUrl}/api/v1/movies/users/usr_bob/watchlist`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    assert.equal(idorReadRes.status, 403);
    const idorReadBody = await idorReadRes.json();
    assert.equal(idorReadBody.error.code, "FORBIDDEN_OWNERSHIP");

    // 4. Alice attempts IDOR to delete Bob's saved movie -> 403 FORBIDDEN_OWNERSHIP
    const idorDelRes = await fetch(`${baseUrl}/api/v1/movies/users/usr_bob/watchlist/mov_02`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    assert.equal(idorDelRes.status, 403);
    const idorDelBody = await idorDelRes.json();
    assert.equal(idorDelBody.error.code, "FORBIDDEN_OWNERSHIP");

    reportLines.push(
      "[PASS] Access Control (BOLA/IDOR): Unauth -> 401, Owner -> 200, Cross-user GET/DELETE -> 403"
    );
  });

  it("SECRETS HANDLING: fails fast in production when JWT_SECRET is missing (no hardcoded fallback)", () => {
    const cleanEnv = { ...process.env, NODE_ENV: "production" };
    delete cleanEnv.JWT_SECRET;

    const proc = spawnSync(
      process.execPath,
      ["-e", "require('./src/day6-auth/jwtUtils').getJwtSecret()"],
      {
        cwd: path.join(__dirname, "../.."),
        env: cleanEnv,
        encoding: "utf-8",
      }
    );

    assert.notEqual(proc.status, 0);
    assert.ok(proc.stderr.includes("FATAL: JWT_SECRET environment variable is required"));

    reportLines.push(
      "[PASS] Secrets Handling: NODE_ENV=production without JWT_SECRET fails fast (no hardcoded secret fallback)"
    );
  });

  it("SENSITIVE-DATA EXPOSURE & HEADERS: suppresses X-Powered-By, enforces security headers, and hides stack traces", async () => {
    const res = await fetch(`${baseUrl}/api/v1/movies/recommendations?genre=InvalidGenre`);
    assert.equal(res.status, 422);

    // Server fingerprint removed + security headers present
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");

    const body = await res.json();
    // Stack trace must NOT be exposed outside development
    assert.equal(body.error.stack, undefined);

    reportLines.push(
      "[PASS] Security Headers & Data Exposure: X-Powered-By disabled, nosniff/DENY active, stack traces hidden"
    );
  });
});
