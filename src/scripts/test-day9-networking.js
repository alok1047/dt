/**
 * Day 9 - Networking & HTTP Debugging Test Suite
 * Context: Public Transport Companion (Route Search & Service Disruption Notices)
 *
 * Verifies:
 * 1. DNS resolution for localhost / loopback
 * 2. HTTPS/TLS 1.3 handshake + HTTP/1.1 request path over ephemeral TLS server
 * 3. Reproduced CORS preflight failure (missing CORS -> no Access-Control-Allow-Origin / Allow-Headers)
 * 4. Fixed CORS preflight (204 No Content) & authenticated Disruption POST (201 Created)
 * 5. Untrusted Origin rejection (403 CORS_ORIGIN_DENIED)
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { exec, execSync } = require("node:child_process");
const { promisify } = require("node:util");
const dns = require("node:dns").promises;
const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

const execAsync = promisify(exec);

const createApp = require("../app");
const { SEED_PASSWORD } = require("../day6-auth/users");
const { resetTransitData } = require("../day6-auth/transitRoutes");

function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { rejectUnauthorized: false }, (res) => {
      const protocol = res.socket.getProtocol();
      const cipher = res.socket.getCipher();
      let raw = "";
      res.on("data", (chunk) => {
        raw += chunk;
      });
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          protocol,
          cipher: cipher?.name,
          body: JSON.parse(raw),
        });
      });
    });
    req.on("error", reject);
  });
}

describe("Day 9 - Networking & HTTP Debugging (Public Transport Companion)", () => {
  let brokenServer;
  let brokenUrl;
  let fixedServer;
  let fixedUrl;
  let tlsServer;
  let tlsPort;
  let tempDir;

  before(async () => {
    resetTransitData();

    // 1. Server WITHOUT CORS middleware (reproduces the broken browser request path)
    const brokenApp = createApp({ silentLogger: true, disableCors: true });
    brokenServer = await new Promise((resolve) => {
      const s = brokenApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    brokenUrl = `http://127.0.0.1:${brokenServer.address().port}`;

    // 2. Server WITH CORS middleware enabled (the fixed production config)
    const fixedApp = createApp({ silentLogger: true });
    fixedServer = await new Promise((resolve) => {
      const s = fixedApp.listen(0, "127.0.0.1", () => resolve(s));
    });
    fixedUrl = `http://127.0.0.1:${fixedServer.address().port}`;

    // 3. Ephemeral TLS/HTTPS server using self-signed OpenSSL certificate
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "transit-tls-"));
    const keyPath = path.join(tempDir, "key.pem");
    const certPath = path.join(tempDir, "cert.pem");
    execSync(
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout "${keyPath}" -out "${certPath}" -days 1 -subj "/CN=localhost" 2>/dev/null`
    );

    tlsServer = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      fixedApp
    );
    await new Promise((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
    tlsPort = tlsServer.address().port;
  });

  after(async () => {
    brokenServer.closeAllConnections?.();
    fixedServer.closeAllConnections?.();
    tlsServer.closeAllConnections?.();
    await new Promise((resolve) => brokenServer.close(resolve));
    await new Promise((resolve) => fixedServer.close(resolve));
    await new Promise((resolve) => tlsServer.close(resolve));
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("resolves DNS for localhost to loopback address", async () => {
    const resolved = await dns.lookup("localhost");
    assert.ok(
      resolved.address === "127.0.0.1" || resolved.address === "::1",
      `Expected loopback IP, got ${resolved.address}`
    );
  });

  it("completes TLS handshake and serves /api/v1/transit/routes/search over HTTPS", async () => {
    const tlsRes = await httpsGetJson(
      `https://127.0.0.1:${tlsPort}/api/v1/transit/routes/search?origin=Central&destination=Airport`
    );
    assert.equal(tlsRes.statusCode, 200);
    assert.ok(tlsRes.protocol === "TLSv1.3" || tlsRes.protocol === "TLSv1.2");
    assert.ok(tlsRes.cipher);
    assert.equal(tlsRes.body.data.recommendedOptions[0].lineName, "Line 1 (Red Metro)");

    // Also verify curl over HTTPS asynchronously so the Node event loop stays non-blocking
    const { stdout } = await execAsync(
      `curl -sk --noproxy "*" -i "https://127.0.0.1:${tlsPort}/api/v1/transit/routes/search?origin=Central&destination=Airport"`
    );
    assert.ok(stdout.includes("200 OK") || stdout.includes("HTTP/1.1 200"));
    assert.ok(stdout.includes("Line 1 (Red Metro)"));
  });

  it("REPRODUCES FAILURE: missing CORS causes OPTIONS preflight without Access-Control-Allow-* headers", async () => {
    const preflightRes = await fetch(`${brokenUrl}/api/v1/transit/disruptions`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.metro.transit",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Content-Type",
      },
    });
    const preflightText = await preflightRes.text();

    // Express's default OPTIONS handler replies 200 "GET, HEAD, POST" with ZERO CORS headers,
    // causing the browser to reject the preflight and block the actual POST request!
    assert.equal(preflightRes.status, 200);
    assert.equal(preflightText, "GET, HEAD, POST");
    assert.equal(preflightRes.headers.get("access-control-allow-origin"), null);
    assert.equal(preflightRes.headers.get("access-control-allow-headers"), null);

    // Simple GET succeeds on HTTP (200), yet lacks Access-Control-Allow-Origin (browser blocks JS read)
    const getRes = await fetch(`${brokenUrl}/api/v1/transit/routes/search`, {
      headers: { Origin: "https://app.metro.transit" },
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("access-control-allow-origin"), null);
  });

  it("VERIFIES FIX: allowed origin passes OPTIONS preflight (204) and authenticated POST /disruptions (201)", async () => {
    // 1. Preflight OPTIONS succeeds with 204 and proper CORS headers
    const preflightRes = await fetch(`${fixedUrl}/api/v1/transit/disruptions`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://app.metro.transit",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Content-Type, X-Request-ID",
      },
    });
    assert.equal(preflightRes.status, 204);
    assert.equal(
      preflightRes.headers.get("access-control-allow-origin"),
      "https://app.metro.transit"
    );
    assert.ok(
      preflightRes.headers.get("access-control-allow-headers").includes("Authorization")
    );
    assert.equal(preflightRes.headers.get("vary"), "Origin");

    // 2. Operator logs in and posts a disruption notice from the allowed SPA origin
    const loginRes = await fetch(`${fixedUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://app.metro.transit",
      },
      body: JSON.stringify({
        email: "dan@metro.transit",
        password: SEED_PASSWORD,
      }),
    });
    const loginData = await loginRes.json();
    assert.equal(loginRes.status, 200);
    const token = loginData.data.token;

    const postRes = await fetch(`${fixedUrl}/api/v1/transit/disruptions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        Origin: "https://app.metro.transit",
      },
      body: JSON.stringify({
        lineId: "bus_express_42",
        lineType: "bus",
        severity: "moderate",
        headline: "Bridge Detour on Express 42",
        description: "Express 42 rerouted via Harbor Tunnel due to water main repair.",
      }),
    });
    const postData = await postRes.json();
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("access-control-allow-origin"), "https://app.metro.transit");
    assert.equal(postRes.headers.get("access-control-expose-headers"), "X-Request-ID");
    assert.ok(postData.data.disruptionId);
  });

  it("SECURITY CHECK: blocks preflight from untrusted origin with 403 CORS_ORIGIN_DENIED", async () => {
    const res = await fetch(`${fixedUrl}/api/v1/transit/disruptions`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://phishing-transit.example",
        "Access-Control-Request-Method": "POST",
      },
    });
    const body = await res.json();
    assert.equal(res.status, 403);
    assert.equal(body.error.code, "CORS_ORIGIN_DENIED");
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  });
});
