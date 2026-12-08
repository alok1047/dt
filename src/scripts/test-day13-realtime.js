/**
 * Day 13 - WebSockets & Realtime Events Test Suite
 * Context: Public Transport Companion (Route Search & Service Disruption Notices)
 *
 * Verifies:
 * 1. Live HTTP->WS broadcast: operator POST /disruptions pushes `disruption.created` only to matching line subscribers
 * 2. Authorization: tampered JWT handshake rejected (401); commuter `disruption.publish` blocked (`FORBIDDEN_ROLE`)
 * 3. Reconnect & Replay: abrupt socket drop triggers exponential-backoff reconnect + `lastSeenSeq` replay
 * 4. Failure Case (Stale & Duplicate Events): duplicate `eventId` and out-of-order `version <= latestVersion` dropped
 */

const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const createApp = require("../app");
const { SEED_PASSWORD } = require("../day6-auth/users");
const { resetTransitData, transitEventBus } = require("../day6-auth/transitRoutes");
const { TransitRealtimeHub } = require("../day13-realtime/transitRealtimeHub");
const { TransitRealtimeClient } = require("../day13-realtime/transitRealtimeClient");

function waitUntil(predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for condition"));
      }
    }, 15);
  });
}

describe("Day 13 - WebSockets & Realtime Disruption Feed (Public Transport Companion)", () => {
  let httpServer;
  let hub;
  let baseUrl;
  let wsUrl;
  let aliceToken;
  let danOperatorToken;
  let onHttpDisruption;
  const reportLines = [];

  before(async () => {
    const app = createApp({ silentLogger: true });
    httpServer = http.createServer(app);
    hub = new TransitRealtimeHub();
    hub.attach(httpServer);

    onHttpDisruption = (evt) => hub.publishDisruptionEvent(evt);
    transitEventBus.on("disruption", onHttpDisruption);

    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = httpServer.address().port;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws/transit`;

    // Login commuter Alice & operator Dan
    const aliceRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@commuter.transit", password: SEED_PASSWORD }),
    });
    aliceToken = (await aliceRes.json()).data.token;

    const danRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "dan@metro.transit", password: SEED_PASSWORD }),
    });
    danOperatorToken = (await danRes.json()).data.token;
  });

  after(async () => {
    transitEventBus.off("disruption", onHttpDisruption);
    hub.close();
    httpServer.closeAllConnections?.();
    await new Promise((resolve) => httpServer.close(resolve));
    const outPath = path.join(__dirname, "../../test-output-day13.txt");
    fs.writeFileSync(outPath, `${reportLines.join("\n")}\n`, "utf-8");
  });

  beforeEach(() => {
    resetTransitData();
  });

  it("broadcasts disruption.created in realtime from HTTP POST only to subscribed transit lines", async () => {
    const redLineClient = new TransitRealtimeClient(wsUrl, {
      token: aliceToken,
      lines: ["subway_line_1_red"],
    });
    const busOnlyClient = new TransitRealtimeClient(wsUrl, {
      lines: ["bus_express_42"],
    });

    await Promise.all([redLineClient.connect(), busOnlyClient.connect()]);

    try {
      const postRes = await fetch(`${baseUrl}/api/v1/transit/disruptions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${danOperatorToken}`,
        },
        body: JSON.stringify({
          lineId: "subway_line_1_red",
          lineType: "subway",
          severity: "severe",
          headline: "Track Power Loss at Central Station",
          description: "Shuttle bus bridge active between Central and North.",
        }),
      });
      assert.equal(postRes.status, 201);

      await waitUntil(() => redLineClient.receivedEvents.length >= 1);
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(redLineClient.receivedEvents.length, 1);
      assert.equal(redLineClient.receivedEvents[0].event, "disruption.created");
      assert.equal(redLineClient.receivedEvents[0].payload.lineId, "subway_line_1_red");
      assert.equal(busOnlyClient.receivedEvents.length, 0);

      reportLines.push(
        "[PASS] Live HTTP->WS broadcast delivered `disruption.created` to subway_line_1_red subscriber (isolated from bus_express_42)"
      );
    } finally {
      redLineClient.close();
      busOnlyClient.close();
    }
  });

  it("AUTHORIZATION: rejects tampered JWT handshake (401) and blocks commuter WS disruption.publish (FORBIDDEN_ROLE)", async () => {
    // 1. Tampered JWT handshake fails with HTTP 401
    const badClient = new TransitRealtimeClient(wsUrl, {
      token: `${aliceToken.slice(0, -6)}xxxxxx`,
    });
    await assert.rejects(
      () => badClient.connect(),
      (err) => err.statusCode === 401
    );

    // 2. Authenticated commuter cannot publish disruptions over WebSocket
    const commuterClient = new TransitRealtimeClient(wsUrl, {
      token: aliceToken,
      lines: ["subway_line_1_red"],
    });
    await commuterClient.connect();

    try {
      commuterClient.sendRaw({
        event: "disruption.publish",
        payload: {
          disruptionId: "disr_spoof_1",
          lineId: "subway_line_1_red",
          headline: "Fake Shutdown",
        },
      });

      await waitUntil(() => commuterClient.errors.length >= 1);
      assert.equal(commuterClient.errors[0].code, "FORBIDDEN_ROLE");
      assert.equal(commuterClient.receivedEvents.length, 0);

      reportLines.push(
        "[PASS] Authorization: tampered JWT rejected (HTTP 401); commuter WS disruption.publish blocked (FORBIDDEN_ROLE)"
      );
    } finally {
      commuterClient.close();
    }
  });

  it("RECONNECT & REPLAY: auto-reconnects after abrupt socket drop and replays missed disruptions via lastSeenSeq", async () => {
    const client = new TransitRealtimeClient(wsUrl, {
      token: aliceToken,
      lines: ["bus_express_42"],
      baseBackoffMs: 20,
      maxBackoffMs: 100,
    });
    await client.connect();

    try {
      // Event 1 while connected
      hub.publishDisruptionEvent({
        event: "disruption.created",
        eventId: "evt_bus_1",
        version: 1,
        payload: {
          disruptionId: "disr_bus_42",
          lineId: "bus_express_42",
          severity: "minor",
          headline: "Traffic Delay on Express 42",
          status: "active",
        },
      });
      await waitUntil(() => client.lastSeenSeq >= 1);
      const seqBeforeDrop = client.lastSeenSeq;

      // Simulate abrupt mobile tunnel drop (abnormal close 1006 -> triggers reconnect)
      client.ws.terminate();

      // Publish 2 events while client is offline
      hub.publishDisruptionEvent({
        event: "disruption.created",
        eventId: "evt_bus_2",
        version: 1,
        payload: {
          disruptionId: "disr_bus_42_detour",
          lineId: "bus_express_42",
          severity: "moderate",
          headline: "Bridge Detour Active",
          status: "active",
        },
      });
      hub.publishDisruptionEvent({
        event: "disruption.resolved",
        eventId: "evt_bus_3",
        version: 2,
        payload: {
          disruptionId: "disr_bus_42",
          lineId: "bus_express_42",
          severity: "none",
          headline: "Express 42 Service Restored",
          status: "resolved",
        },
      });

      // Wait for automatic reconnect + replay of both missed events
      await waitUntil(() => client.lastSeenSeq >= seqBeforeDrop + 2);
      assert.equal(client.receivedEvents.length, 3);
      assert.equal(client.activeDisruptions.get("disr_bus_42").status, "resolved");
      assert.equal(client.activeDisruptions.get("disr_bus_42").version, 2);

      reportLines.push(
        "[PASS] Reconnect & Replay: abrupt drop recovered via exponential backoff; missed events replayed with lastSeenSeq"
      );
    } finally {
      client.close();
    }
  });

  it("FAILURE CASE (Stale & Duplicate Events): drops duplicate eventId and out-of-order stale version", async () => {
    const client = new TransitRealtimeClient(wsUrl, {
      token: aliceToken,
      lines: ["tram_line_7_green"],
    });
    await client.connect();

    try {
      // Server accepts v1 and v2
      const r1 = hub.publishDisruptionEvent({
        event: "disruption.created",
        eventId: "evt_tram_v1",
        version: 1,
        payload: {
          disruptionId: "disr_tram_7",
          lineId: "tram_line_7_green",
          severity: "moderate",
          headline: "Tram 7 Signal Fault",
          status: "active",
        },
      });
      const r2 = hub.publishDisruptionEvent({
        event: "disruption.resolved",
        eventId: "evt_tram_v2",
        version: 2,
        payload: {
          disruptionId: "disr_tram_7",
          lineId: "tram_line_7_green",
          severity: "none",
          headline: "Tram 7 Cleared",
          status: "resolved",
        },
      });
      assert.equal(r1.accepted, true);
      assert.equal(r2.accepted, true);

      // Server-side guards reject duplicate eventId and stale version <= 2
      const dupServer = hub.publishDisruptionEvent({
        event: "disruption.resolved",
        eventId: "evt_tram_v2",
        version: 3,
        payload: { disruptionId: "disr_tram_7", lineId: "tram_line_7_green", status: "resolved" },
      });
      assert.equal(dupServer.accepted, false);
      assert.equal(dupServer.reason, "DUPLICATE_EVENT");

      const staleServer = hub.publishDisruptionEvent({
        event: "disruption.created",
        eventId: "evt_tram_stale_v1",
        version: 1,
        payload: { disruptionId: "disr_tram_7", lineId: "tram_line_7_green", status: "active" },
      });
      assert.equal(staleServer.accepted, false);
      assert.equal(staleServer.reason, "STALE_EVENT");

      await waitUntil(() => client.receivedEvents.length === 2);

      // Client-side guards also reject duplicate and stale frames if retransmitted by a proxy/broker
      client.handleMessage({
        event: "disruption.resolved",
        eventId: "evt_tram_v2",
        seq: 99,
        version: 2,
        payload: { disruptionId: "disr_tram_7", lineId: "tram_line_7_green", status: "resolved" },
      });
      client.handleMessage({
        event: "disruption.created",
        eventId: "evt_tram_delayed_v1",
        seq: 100,
        version: 1,
        payload: { disruptionId: "disr_tram_7", lineId: "tram_line_7_green", status: "active" },
      });

      assert.equal(client.droppedStaleOrDuplicate.length, 2);
      assert.equal(client.droppedStaleOrDuplicate[0].reason, "DUPLICATE_EVENT");
      assert.equal(client.droppedStaleOrDuplicate[1].reason, "STALE_EVENT");
      assert.equal(client.activeDisruptions.get("disr_tram_7").status, "resolved");

      reportLines.push(
        "[PASS] Failure Case (Stale & Duplicate): server + client dropped DUPLICATE_EVENT and STALE_EVENT, preserving resolved v2"
      );
    } finally {
      client.close();
    }
  });
});
