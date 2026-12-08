const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const { verifyAccessToken } = require("../day6-auth/jwtUtils");

const MAX_REPLAY_EVENTS = 100;
const MAX_SEEN_EVENT_IDS = 500;

/**
 * TransitRealtimeHub (WebSocket Server for Public Transport Companion)
 *
 * Features:
 * - Path: `/ws/transit`
 * - Authorization:
 *   - Upgrade handshake accepts optional JWT (`Authorization: Bearer <jwt>` or `?token=<jwt>`).
 *   - Invalid/expired JWT -> upgrade rejected with `HTTP/1.1 401 Unauthorized`.
 *   - No token -> allowed as read-only `guest` for public disruption notices.
 *   - Role-based publish guard: only `operator` or `admin` may send `disruption.publish`.
 * - Reconnect & Replay:
 *   - Maintains monotonic `seq` and a bounded ring-buffer of recent disruption events.
 *   - Clients send `lastSeenSeq` in `transit.subscribe` to replay missed alerts after reconnect.
 * - Stale & Duplicate Event Filtering:
 *   - Deduplicates inbound `eventId` keys (`DUPLICATE_EVENT`).
 *   - Rejects out-of-order updates where `version <= latestVersionByDisruption` (`STALE_EVENT`).
 */
class TransitRealtimeHub {
  constructor() {
    this.seq = 0;
    this.replayBuffer = [];
    this.seenEventIds = new Set();
    this.latestVersionByDisruption = new Map();
    this.clients = new Set();
    this.wss = null;
  }

  /**
   * Authenticates WebSocket upgrade request.
   * Rejects invalid/expired tokens; permits anonymous read-only guests when no token is passed.
   */
  authenticateUpgrade(req) {
    const authHeader = req.headers.authorization;
    const urlObj = new URL(req.url, "http://localhost");
    const queryToken = urlObj.searchParams.get("token");

    let rawToken = null;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      rawToken = authHeader.slice(7).trim();
    } else if (queryToken) {
      rawToken = queryToken.trim();
    }

    if (!rawToken) {
      return {
        authenticated: false,
        userId: `guest_${crypto.randomUUID().slice(0, 8)}`,
        role: "guest",
      };
    }

    const decoded = verifyAccessToken(rawToken);
    return {
      authenticated: true,
      userId: decoded.sub,
      role: decoded.role,
      name: decoded.name,
    };
  }

  /**
   * Attaches WebSocketServer onto an existing Node HTTP/HTTPS server at `/ws/transit`.
   */
  attach(httpServer) {
    this.wss = new WebSocketServer({ noServer: true });

    httpServer.on("upgrade", (req, socket, head) => {
      const urlObj = new URL(req.url, "http://localhost");
      if (urlObj.pathname !== "/ws/transit") {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      let identity;
      try {
        identity = this.authenticateUpgrade(req);
      } catch (err) {
        const reason = err.name === "TokenExpiredError" ? "Token expired" : "Invalid token";
        socket.write(
          `HTTP/1.1 401 Unauthorized\r\nX-Auth-Error: ${reason}\r\nConnection: close\r\n\r\n`
        );
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws, identity);
      });
    });

    return this.wss;
  }

  handleConnection(ws, identity) {
    const clientState = {
      ws,
      connectionId: `conn_${crypto.randomUUID().slice(0, 8)}`,
      userId: identity.userId,
      role: identity.role,
      subscribedLines: new Set(["*"]),
    };
    this.clients.add(clientState);

    this.sendJson(ws, {
      event: "system.connected",
      connectionId: clientState.connectionId,
      userId: clientState.userId,
      role: clientState.role,
      serverSeq: this.seq,
      subscribedLines: ["*"],
    });

    ws.on("message", (raw) => {
      this.handleClientMessage(clientState, raw.toString());
    });

    ws.on("close", () => {
      this.clients.delete(clientState);
    });
  }

  handleClientMessage(clientState, rawMessage) {
    let msg;
    try {
      msg = JSON.parse(rawMessage);
    } catch {
      this.sendJson(clientState.ws, {
        event: "system.error",
        code: "MALFORMED_JSON",
        message: "WebSocket frame must contain valid JSON",
      });
      return;
    }

    if (msg.event === "transit.ping") {
      this.sendJson(clientState.ws, {
        event: "system.pong",
        serverTime: new Date().toISOString(),
        serverSeq: this.seq,
      });
      return;
    }

    if (msg.event === "transit.subscribe") {
      const lines = Array.isArray(msg.lines) && msg.lines.length > 0 ? msg.lines : ["*"];
      clientState.subscribedLines = new Set(lines);

      const lastSeenSeq = Number.isInteger(msg.lastSeenSeq) ? msg.lastSeenSeq : null;
      const replayedCount =
        lastSeenSeq !== null ? this.replayMissedEvents(clientState, lastSeenSeq) : 0;

      this.sendJson(clientState.ws, {
        event: "transit.subscribed",
        lines: [...clientState.subscribedLines],
        replayedCount,
        serverSeq: this.seq,
      });
      return;
    }

    if (msg.event === "disruption.publish") {
      if (!["operator", "admin"].includes(clientState.role)) {
        this.sendJson(clientState.ws, {
          event: "system.error",
          code: "FORBIDDEN_ROLE",
          message: `Role '${clientState.role}' is not authorized to publish transit disruptions.`,
        });
        return;
      }

      const result = this.publishDisruptionEvent({
        event: msg.action === "resolve" ? "disruption.resolved" : "disruption.created",
        eventId: msg.eventId,
        version: msg.version,
        payload: msg.payload,
      });

      if (!result.accepted) {
        this.sendJson(clientState.ws, {
          event: "system.error",
          code: result.reason,
          message: result.message,
        });
      }
      return;
    }

    this.sendJson(clientState.ws, {
      event: "system.error",
      code: "UNKNOWN_EVENT",
      message: `Unsupported realtime event '${msg.event || "unknown"}'`,
    });
  }

  /**
   * Publishes a disruption event to all matching subscribed clients after duplicate & stale checks.
   */
  publishDisruptionEvent({ event = "disruption.created", eventId, version = 1, payload }) {
    if (!payload || !payload.disruptionId || !payload.lineId) {
      return {
        accepted: false,
        reason: "INVALID_PAYLOAD",
        message: "payload.disruptionId and payload.lineId are required",
      };
    }

    const resolvedEventId = eventId || `evt_${crypto.randomUUID().slice(0, 8)}`;

    // 1. Duplicate event check
    if (this.seenEventIds.has(resolvedEventId)) {
      return {
        accepted: false,
        reason: "DUPLICATE_EVENT",
        message: `Duplicate eventId '${resolvedEventId}' dropped`,
      };
    }

    // 2. Stale / out-of-order version check
    const prevVersion = this.latestVersionByDisruption.get(payload.disruptionId) || 0;
    if (version <= prevVersion) {
      return {
        accepted: false,
        reason: "STALE_EVENT",
        message: `Stale version ${version} <= latest version ${prevVersion} for ${payload.disruptionId}`,
      };
    }

    // Record idempotency + monotonic version
    this.seenEventIds.add(resolvedEventId);
    if (this.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = this.seenEventIds.values().next().value;
      this.seenEventIds.delete(oldest);
    }
    this.latestVersionByDisruption.set(payload.disruptionId, version);

    this.seq += 1;
    const envelope = {
      event,
      eventId: resolvedEventId,
      seq: this.seq,
      version,
      publishedAt: new Date().toISOString(),
      payload,
    };

    this.replayBuffer.push(envelope);
    if (this.replayBuffer.length > MAX_REPLAY_EVENTS) {
      this.replayBuffer.shift();
    }

    for (const client of this.clients) {
      if (this.matchesSubscription(client, payload.lineId)) {
        this.sendJson(client.ws, envelope);
      }
    }

    return { accepted: true, envelope };
  }

  replayMissedEvents(clientState, lastSeenSeq) {
    let replayed = 0;
    for (const envelope of this.replayBuffer) {
      if (
        envelope.seq > lastSeenSeq &&
        this.matchesSubscription(clientState, envelope.payload.lineId)
      ) {
        this.sendJson(clientState.ws, { ...envelope, replayed: true });
        replayed++;
      }
    }
    return replayed;
  }

  matchesSubscription(clientState, lineId) {
    return (
      clientState.subscribedLines.has("*") ||
      clientState.subscribedLines.has(lineId)
    );
  }

  sendJson(ws, data) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(data));
    }
  }

  close() {
    for (const client of this.clients) {
      client.ws.terminate();
    }
    this.clients.clear();
    if (this.wss) {
      this.wss.close();
    }
  }
}

module.exports = { TransitRealtimeHub };
