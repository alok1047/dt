# Day 13 – WebSockets & Realtime Events

## Context: Public Transport Companion (Route Search & Service Disruption Notices)
Real-time transit disruption feed built with WebSockets (`ws`) on `/ws/transit` ([transitRealtimeHub.js](file:///Users/alokagrahari/Downloads/DT/src/day13-realtime/transitRealtimeHub.js), [transitRealtimeClient.js](file:///Users/alokagrahari/Downloads/DT/src/day13-realtime/transitRealtimeClient.js)), bridged to `POST /api/v1/transit/disruptions` via `transitEventBus` in [transitRoutes.js](file:///Users/alokagrahari/Downloads/DT/src/day6-auth/transitRoutes.js).

---

## 1. Realtime Architecture & Event Contract

```mermaid
sequenceDiagram
    autonumber
    actor Operator as Operator (HTTP POST / WS)
    participant API as Transit API + transitEventBus
    participant Hub as TransitRealtimeHub (/ws/transit)
    actor Commuter as Commuter Client (WS)

    Commuter->>Hub: Upgrade /ws/transit (Optional Bearer JWT)
    Hub-->>Commuter: system.connected { connectionId, role, serverSeq }
    Commuter->>Hub: transit.subscribe { lines: ["subway_line_1_red"], lastSeenSeq }
    Operator->>API: POST /api/v1/transit/disruptions (Operator JWT)
    API->>Hub: transitEventBus.emit("disruption", v1)
    Hub-->>Commuter: disruption.created { eventId, seq: 1, version: 1, payload }
    Note over Commuter,Hub: Mobile subway tunnel drop (close 1006)
    Commuter->>Hub: Auto-reconnect (exponential backoff) + transit.subscribe { lastSeenSeq: 1 }
    Hub-->>Commuter: Replay seq > 1 (disruption.resolved v2)
```

### Event Names & Payloads

| Direction | Event Name | Payload Shape | Purpose |
| :--- | :--- | :--- | :--- |
| **Server ➔ Client** | `system.connected` | `{ connectionId, userId, role, serverSeq, subscribedLines }` | Confirms handshake identity & current server sequence. |
| **Client ➔ Server** | `transit.subscribe` | `{ lines: ["subway_line_1_red"], lastSeenSeq?: number }` | Filters alerts to commuter's lines and triggers missed-event replay. |
| **Server ➔ Client** | `disruption.created` / `disruption.resolved` | `{ eventId, seq, version, publishedAt, payload: { disruptionId, lineId, severity, headline, status } }` | Pushes live disruption lifecycle changes. |
| **Client ➔ Server** | `disruption.publish` | `{ eventId, version, action?, payload }` | Operator/admin-only WS publish (blocked for commuters/guests). |
| **Server ➔ Client** | `system.error` | `{ code: "FORBIDDEN_ROLE" \| "DUPLICATE_EVENT" \| "STALE_EVENT", message }` | Reports authorization or ordering rejections. |

---

## 2. Authorization, Reconnect & Stale/Duplicate Handling

- **Authorization**:
  - **Handshake (`authenticateUpgrade`)**: Accepts optional `Authorization: Bearer <jwt>` (or `?token=<jwt>`). Valid tokens bind `userId` and `role` (`commuter`, `operator`, `admin`); missing tokens fall back to read-only `guest` so unauthenticated commuters still receive public emergency notices; **invalid/expired JWTs are rejected at upgrade with `HTTP/1.1 401 Unauthorized`**.
  - **Publish RBAC**: `disruption.publish` requires `operator` or `admin`; commuters/guests receive `system.error` (`FORBIDDEN_ROLE`).
- **Reconnect Behavior (`TransitRealtimeClient`)**:
  - Unexpected disconnects (`code !== 1000`) schedule reconnects using **exponential backoff + random jitter** (`min(baseMs * 2^attempt, maxMs) + jitter`).
  - Upon reconnect, the client automatically sends `transit.subscribe` with `lastSeenSeq`, and the server replays matching events with `seq > lastSeenSeq` from a bounded ring buffer (`MAX_REPLAY_EVENTS = 100`).
- **Stale & Duplicate Event Handling**:
  - **Duplicates**: Both server and client track processed `eventId` values (`seenEventIds`) and drop duplicates (`DUPLICATE_EVENT`).
  - **Stale / Out-of-Order Events**: Both server and client enforce monotonic `version` per `disruptionId` (`latestVersionByDisruption`); any frame with `version <= latestVersion` is rejected (`STALE_EVENT`), ensuring delayed `"active"` v1 packets never overwrite `"resolved"` v2 state.

---

## 3. Documented Assumptions & Failure Case

### Assumptions
- Commuters tolerate a bounded replay window of the last `100` disruption events (`MAX_REPLAY_EVENTS = 100`); if a client is offline longer than 100 events, it falls back to `GET /api/v1/transit/disruptions` for full state hydration.
- Single-node in-memory replay buffer is used for the prototype; horizontal scaling across multiple API instances would back `transitEventBus` and `replayBuffer` with Redis Pub/Sub + Redis Streams.

### Demonstrated Failure Case: Stale Out-of-Order Packet & Duplicate Delivery After Tunnel Reconnect
- **Scenario**: Tram 7 experiences a fault (`disr_tram_7`, `version: 1`, `status: "active"`), then clears (`version: 2`, `status: "resolved"`). A duplicate `evt_tram_v2` and a delayed stale `version: 1` (`status: "active"`) frame arrive afterward.
- **Result**: Both server-side (`DUPLICATE_EVENT` / `STALE_EVENT`) and client-side (`droppedStaleOrDuplicate`) guards reject them, keeping `activeDisruptions.get("disr_tram_7").status === "resolved"`.

---

## 4. Verification Evidence

Run `npm run test:day13` ([test-day13-realtime.js](file:///Users/alokagrahari/Downloads/DT/src/scripts/test-day13-realtime.js), output in [test-output-day13.txt](file:///Users/alokagrahari/Downloads/DT/test-output-day13.txt)):
```text
[PASS] Live HTTP->WS broadcast delivered `disruption.created` to subway_line_1_red subscriber (isolated from bus_express_42)
[PASS] Authorization: tampered JWT rejected (HTTP 401); commuter WS disruption.publish blocked (FORBIDDEN_ROLE)
[PASS] Reconnect & Replay: abrupt drop recovered via exponential backoff; missed events replayed with lastSeenSeq
[PASS] Failure Case (Stale & Duplicate): server + client dropped DUPLICATE_EVENT and STALE_EVENT, preserving resolved v2
```

- **ESLint (`npm run lint`)**: `0` errors, `0` warnings.
- **Visual Proof**: [Screenshot 2026-12-08 Day 13 WebSockets Realtime.png](file:///Users/alokagrahari/Downloads/DT/ss/Screenshot%202026-12-08%20Day%2013%20WebSockets%20Realtime.png)
