# Day 12 – Security Review

## Context: Movie Discovery App (Filters, Watchlists & Recommendation Ranking)
Security threat model, code audit, hardening fixes, and automated verification for the Movie Discovery API ([movieRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day8-movies/movieRoutes.js), [app.js](file:///Users/alokagrahari/Downloads/DT/src/app.js), [securityHeaders.js](file:///Users/alokagrahari/Downloads/DT/src/middlewares/securityHeaders.js), and [jwtUtils.js](file:///Users/alokagrahari/Downloads/DT/src/day6-auth/jwtUtils.js)).

---

## 1. Threat Model

### 5 Protected Assets
1. **User Watchlists (`watchlistsByUser`)**: Private user viewing preferences and saved movie queues.
2. **Recommendation Ranking & Match Scores**: Personalized recommendation ordering (`matchScore`, `rating`, `year`).
3. **JWT Signing Secret & User Credentials**: Cryptographic trust root for user sessions and role claims.
4. **Movie Catalog & Filter Endpoints**: Curated film metadata (`SAMPLE_MOVIES`) exposed via query filters.
5. **API Availability & Event-Loop Compute**: Protection against CPU-exhausting ReDoS regex filters or oversized payloads.

### 3 Threats & Mitigations

| # | Threat | Attack Vector | Mitigation Implemented |
| :---: | :--- | :--- | :--- |
| **1** | **Broken Object-Level Authorization (BOLA / IDOR)** | Authenticated user `usr_alice` calls `GET` or `DELETE /api/v1/movies/users/usr_bob/watchlist` to inspect or wipe Bob's saved movies. | Added per-user isolated watchlists behind `authenticateToken` + `requireOwnership("userId")`, enforcing `401 TOKEN_REQUIRED` (unauth) and `403 FORBIDDEN_OWNERSHIP` (cross-user). |
| **2** | **Injection (NoSQL Operator, ReDoS & Reflected XSS)** | Attacker sends `?genre[$ne]=Sci-Fi`, `{ "movieId": { "$ne": null } }`, ReDoS `?q=(a+)+$`, or `movieId: "<script>alert(1)</script>"`. | Applied Zod `.strict()` schemas, strict alphanumeric regexes (`safeMovieIdSchema`, `q` max `64` chars), and plain `.toLowerCase().includes()` matching (no dynamic `new RegExp`). |
| **3** | **Secrets Hardcoding & Sensitive-Data Exposure** | Static fallback `JWT_SECRET` used in production; `X-Powered-By: Express` fingerprinting; leaking stack traces in error payloads. | Updated [jwtUtils.js](file:///Users/alokagrahari/Downloads/DT/src/day6-auth/jwtUtils.js) to fail fast in `NODE_ENV=production` if `JWT_SECRET` is missing and use a random 256-bit ephemeral dev secret otherwise; added [securityHeaders.js](file:///Users/alokagrahari/Downloads/DT/src/middlewares/securityHeaders.js) + `app.disable("x-powered-by")`. |

---

## 2. Security Controls Architecture

```mermaid
flowchart TD
    Req["HTTP Request"] --> Headers["securityHeadersMiddleware\nnosniff | X-Frame-Options: DENY | no-referrer\nX-Powered-By disabled"]
    Headers --> Route{"Route Type"}
    Route -->|GET /api/v1/movies/recommendations| ZodStrict["Zod .strict() Filter & Search Check\nRejects ?genre[$ne], ReDoS, invalid enums (422)"]
    Route -->|/api/v1/movies/users/:userId/watchlist| Auth["authenticateToken (401)\nrequireOwnership('userId') (403)"]
    Auth --> SafeId["safeMovieIdSchema /^[a-zA-Z0-9_-]+$/\nBlocks XSS & operator objects (422)"]
    SafeId --> Store["Per-User Isolated Watchlist Map"]
```

---

## 3. Code Audit Findings & Fixes Applied

1. **Silent Stripping of Operator Query Keys Caught During Verification**:
   - During initial testing of `GET /api/v1/movies/recommendations?genre[$ne]=Sci-Fi`, Express 5 parsed `genre[$ne]` as an unknown query key, and Zod's default `z.object()` silently stripped it, returning `200 OK` with unfiltered movies.
   - **Fix**: Added `.strict()` to `recommendationsQuerySchema` and `watchlistAddBodySchema` in [movieRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day8-movies/movieRoutes.js) so unexpected operator keys now fail cleanly with `422 VALIDATION_ERROR`.
2. **Removed Static Fallback JWT Secret**:
   - Replaced the static string fallback in [jwtUtils.js](file:///Users/alokagrahari/Downloads/DT/src/day6-auth/jwtUtils.js) with `crypto.randomBytes(32).toString("hex")` in dev/test and a strict startup throw when `NODE_ENV === "production"` lacks `JWT_SECRET`.
3. **Security Headers & Fingerprinting Removal**:
   - Disabled `X-Powered-By` in [app.js](file:///Users/alokagrahari/Downloads/DT/src/app.js) and added [securityHeaders.js](file:///Users/alokagrahari/Downloads/DT/src/middlewares/securityHeaders.js).

---

## 4. API Example: Blocked IDOR vs. Authorized Access

### Blocked Cross-User Watchlist Read (`403 Forbidden`):
```http
GET /api/v1/movies/users/usr_bob/watchlist HTTP/1.1
Authorization: Bearer <usr_alice_jwt>
```
```json
{
  "success": false,
  "error": {
    "code": "FORBIDDEN_OWNERSHIP",
    "message": "Access forbidden. You do not have permission to view or modify another commuter's private travel data.",
    "details": {
      "authenticatedUser": "usr_alice",
      "targetResourceOwner": "usr_bob"
    }
  }
}
```

### Blocked Injection Query (`422 Validation Error`):
```http
GET /api/v1/movies/recommendations?genre[$ne]=Sci-Fi HTTP/1.1
```
Returns `422 VALIDATION_ERROR`.

---

## 5. Verification Evidence

Run `npm run test:day12` ([test-day12-security.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day12-security.js), output in [test-output-day12.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day12.txt)):
```text
[PASS] Injection Defense: NoSQL operator (?genre[$ne], {$ne}), ReDoS (a+)+$, and XSS movieId blocked with 422
[PASS] Access Control (BOLA/IDOR): Unauth -> 401, Owner -> 200, Cross-user GET/DELETE -> 403
[PASS] Secrets Handling: NODE_ENV=production without JWT_SECRET fails fast (no hardcoded secret fallback)
[PASS] Security Headers & Data Exposure: X-Powered-By disabled, nosniff/DENY active, stack traces hidden
```

- **Secret Scan (`git grep`)**: clean across `src/`.
- **ESLint (`npm run lint`)**: `0` errors, `0` warnings.
- **Visual Proof**: [Screenshot 2026-12-07 Day 12 Security Review.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-07%20Day%2012%20Security%20Review.png)
