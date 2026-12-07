# Day 9 – Networking & HTTP Debugging

## Context: Public Transport Companion (Route Search & Service Disruption Notices)
End-to-end investigation of a browser-to-server request path for the Public Transport Companion app ([app.js](file:///Users/alokagrahari/Downloads/DT/src/app.js), [transitRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day6-auth/transitRoutes.js), and [cors.js](file:///Users/alokagrahari/Downloads/DT/src/middlewares/cors.js)), covering DNS, TCP/TLS, HTTP status codes, CORS preflight behavior, and a reproduced cross-origin API failure.

---

## 1. Request Path: Browser to Transit API Server

```mermaid
sequenceDiagram
    autonumber
    actor Browser as Browser SPA (https://app.metro.transit)
    participant DNS as DNS Resolver
    participant TLS as TCP + TLS 1.3 Termination
    participant CORS as Express CORS Middleware
    participant API as Transit Routes (/api/v1/transit/*)

    Browser->>DNS: Resolve api.metro.transit (or localhost)
    DNS-->>Browser: IP Address (127.0.0.1 / A or AAAA record)
    Browser->>TLS: TCP SYN / SYN-ACK / ACK + TLS 1.3 ClientHello
    TLS-->>Browser: Certificate + AEAD-AES256-GCM-SHA384 Session Established
    Browser->>CORS: OPTIONS /api/v1/transit/disruptions (Origin + Authorization preflight)
    alt Allowed Origin
        CORS-->>Browser: 204 No Content + Access-Control-Allow-Origin + Allow-Headers
        Browser->>API: POST /api/v1/transit/disruptions (Bearer JWT)
        API-->>Browser: 201 Created + X-Request-ID
    else Missing CORS (Reproduced Failure)
        API-->>Browser: 200 "GET, HEAD, POST" (NO Access-Control-Allow-* headers -> Browser blocks POST!)
    else Untrusted Origin
        CORS-->>Browser: 403 Forbidden (CORS_ORIGIN_DENIED)
    end
```

### Layer-by-Layer Breakdown:
1. **DNS (Domain Name System)**:
   - Translates the API hostname (`localhost` in local verification -> `127.0.0.1` via `dig +short localhost` and `dns.lookup("localhost")`) into an IP address before any packet can be routed.
   - Misconfigured `A`/`CNAME` records or stale TTLs manifest immediately as `ERR_NAME_NOT_RESOLVED` before TCP even starts.
2. **TCP & TLS (Transport + Encryption)**:
   - Establishes a reliable connection via TCP 3-way handshake (`* Connected to 127.0.0.1 port 18443`), followed by a **TLS 1.3 handshake** (`AEAD-AES256-GCM-SHA384` verified against an ephemeral self-signed X.509 certificate).
   - Protects commuter route queries and operator JWT `Authorization: Bearer` tokens from eavesdropping or tampering in transit.
3. **HTTP Status Semantics**:
   - `200 OK`: Successful `GET /api/v1/transit/routes/search` or `GET /api/v1/transit/disruptions`.
   - `204 No Content`: Successful CORS `OPTIONS` preflight without a body.
   - `201 Created`: Authorized operator publishes a new disruption notice (`POST /api/v1/transit/disruptions`).
   - `401 Unauthorized` / `403 Forbidden`: Invalid/expired JWT vs. untrusted origin (`CORS_ORIGIN_DENIED`) or insufficient role (`FORBIDDEN_ROLE`).
4. **CORS (Cross-Origin Resource Sharing)**:
   - When the browser SPA (`https://app.metro.transit`) calls the Transit API (`https://api.metro.transit`) with `Authorization` and `Content-Type: application/json`, the browser automatically sends an `OPTIONS` preflight first.
   - The server must explicitly respond with `Access-Control-Allow-Origin` (allowlisted, never blindly reflected) and `Access-Control-Allow-Headers: Content-Type, Authorization, X-Request-ID`.

---

## 2. Documented Assumptions

- Commuter web clients run on a separate origin (`https://app.metro.transit`, `http://localhost:3000`, or `http://127.0.0.1:5173`) from the backend API origin.
- TLS termination in local verification uses an ephemeral self-signed `openssl` certificate (`CN=localhost`, verified via Node `https` with `rejectUnauthorized: false` and `curl -sk`); production uses a CA-signed certificate with HSTS.
- Loopback `curl` tests pass `--noproxy "*"` to bypass the shell's outbound `HTTP_PROXY` environment variable.

---

## 3. Reproduced Failure Case & Diagnosis

### Failure Scenario: Missing CORS Middleware Blocks Operator Disruption Publishing
- **Symptom**: Operators logged into `https://app.metro.transit` cannot publish disruption alerts (`POST /api/v1/transit/disruptions`). Network requests show `OPTIONS` completing without reaching the `POST` handler, and `GET /api/v1/transit/routes/search` fails in browser `fetch()` despite returning HTTP `200`.
- **Root Cause Diagnosis**:
  Running `createApp({ disableCors: true })` reproduces the exact behavior:
  1. Express does not have CORS headers configured, so its built-in default `OPTIONS` handler responds `200 OK` with plain-text body `"GET, HEAD, POST"` and **zero `Access-Control-Allow-Origin` or `Access-Control-Allow-Headers` headers**.
  2. The browser's Same-Origin Policy fails the preflight check and blocks the follow-up `POST /api/v1/transit/disruptions` before it ever leaves the browser.
- **Fix Implemented**: Added [cors.js](file:///Users/alokagrahari/Downloads/DT/src/middlewares/cors.js) and registered it in [app.js](file:///Users/alokagrahari/Downloads/DT/src/app.js) before routes.
  - Allowlisted origins receive `204 No Content` on `OPTIONS`, `Access-Control-Allow-Origin: <origin>`, `Vary: Origin`, `Access-Control-Allow-Headers: Content-Type, Authorization, X-Request-ID`, and `Access-Control-Expose-Headers: X-Request-ID`.
  - Untrusted origins (`https://phishing-transit.example`) are blocked on preflight with `403 CORS_ORIGIN_DENIED`.

---

## 4. How the Result Was Tested

1. **Live `dig` + `curl -vk` TLS 1.3 Trace**:
   ```text
   127.0.0.1
   * Connected to 127.0.0.1 (127.0.0.1) port 18443
   * SSL connection using TLSv1.3 / AEAD-AES256-GCM-SHA384 / [blank] / UNDEF
   < HTTP/1.1 204 No Content
   < Vary: Origin
   < Access-Control-Allow-Origin: https://app.metro.transit
   < Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS
   < Access-Control-Allow-Headers: Content-Type, Authorization, X-Request-ID
   < Access-Control-Expose-Headers: X-Request-ID
   ```
2. **Automated Test Suite (`npm run test:day9`)** ([test-day9-networking.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day9-networking.js), output in [test-output-day9.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day9.txt)):
   - `5 / 5` tests passed: DNS lookup, HTTPS/TLS handshake + `GET /api/v1/transit/routes/search`, reproduced missing-CORS failure, fixed preflight + `POST /api/v1/transit/disruptions` (`201 Created`), and untrusted-origin `403 CORS_ORIGIN_DENIED` check.
3. **Visual Proof**: [Screenshot 2026-12-03 Day 9 Networking HTTP Debugging.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-03%20Day%209%20Networking%20HTTP%20Debugging.png)
