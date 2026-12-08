const WebSocket = require("ws");

/**
 * Reconnect-Capable WebSocket Client for Public Transport Companion
 *
 * Handles:
 * - Exponential backoff with jitter on unexpected connection drops
 * - Automatic resubscription with `lastSeenSeq` to replay missed disruptions
 * - Client-side duplicate (`seenEventIds`) and stale (`version <= latestVersion`) filtering
 */
class TransitRealtimeClient {
  constructor(url, options = {}) {
    this.url = url;
    this.token = options.token || null;
    this.lines = options.lines || ["*"];
    this.baseBackoffMs = options.baseBackoffMs || 25;
    this.maxBackoffMs = options.maxBackoffMs || 500;

    this.ws = null;
    this.closedIntentionally = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;

    this.lastSeenSeq = 0;
    this.seenEventIds = new Set();
    this.latestVersionByDisruption = new Map();
    this.activeDisruptions = new Map();

    this.receivedEvents = [];
    this.droppedStaleOrDuplicate = [];
    this.errors = [];
    this.onEvent = options.onEvent || null;
  }

  connect() {
    this.closedIntentionally = false;
    return new Promise((resolve, reject) => {
      const headers = this.token ? { Authorization: `Bearer ${this.token}` } : {};
      const ws = new WebSocket(this.url, { headers });
      this.ws = ws;

      let settled = false;

      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        this.handleMessage(msg);
        if (msg.event === "system.connected" && !settled) {
          settled = true;
          this.reconnectAttempts = 0;
          // Subscribe (with lastSeenSeq for replay if reconnecting)
          ws.send(
            JSON.stringify({
              event: "transit.subscribe",
              lines: this.lines,
              lastSeenSeq: this.lastSeenSeq > 0 ? this.lastSeenSeq : undefined,
            })
          );
          resolve(msg);
        }
      });

      ws.on("error", (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      ws.on("unexpected-response", (req, res) => {
        if (!settled) {
          settled = true;
          const err = new Error(`WebSocket upgrade rejected with HTTP ${res.statusCode}`);
          err.statusCode = res.statusCode;
          reject(err);
        }
      });

      ws.on("close", (code) => {
        if (!this.closedIntentionally && code !== 1000 && settled) {
          this.scheduleReconnect();
        }
      });
    });
  }

  scheduleReconnect() {
    if (this.closedIntentionally || this.reconnectTimer) return;
    const expDelay = Math.min(
      this.baseBackoffMs * Math.pow(2, this.reconnectAttempts),
      this.maxBackoffMs
    );
    const jitter = Math.floor(Math.random() * 10);
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, expDelay + jitter);
  }

  /**
   * Processes incoming disruption envelopes with client-side deduplication and stale-version rejection.
   */
  handleMessage(msg) {
    if (msg.event === "system.error") {
      this.errors.push(msg);
      return;
    }

    if (!msg.event || !msg.event.startsWith("disruption.")) {
      return;
    }

    // 1. Duplicate check by eventId
    if (msg.eventId && this.seenEventIds.has(msg.eventId)) {
      this.droppedStaleOrDuplicate.push({ reason: "DUPLICATE_EVENT", msg });
      return;
    }

    // 2. Stale version check by disruptionId + version
    const disruptionId = msg.payload?.disruptionId;
    const prevVersion = this.latestVersionByDisruption.get(disruptionId) || 0;
    if (disruptionId && typeof msg.version === "number" && msg.version <= prevVersion) {
      this.droppedStaleOrDuplicate.push({ reason: "STALE_EVENT", msg });
      return;
    }

    if (msg.eventId) this.seenEventIds.add(msg.eventId);
    if (disruptionId && typeof msg.version === "number") {
      this.latestVersionByDisruption.set(disruptionId, msg.version);
    }
    if (typeof msg.seq === "number" && msg.seq > this.lastSeenSeq) {
      this.lastSeenSeq = msg.seq;
    }

    if (disruptionId) {
      this.activeDisruptions.set(disruptionId, {
        ...msg.payload,
        version: msg.version,
      });
    }

    this.receivedEvents.push(msg);
    if (this.onEvent) this.onEvent(msg);
  }

  sendRaw(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  close() {
    this.closedIntentionally = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, "Client shutdown");
    }
  }
}

module.exports = { TransitRealtimeClient };
